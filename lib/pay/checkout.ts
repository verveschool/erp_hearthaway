import { z } from 'zod';
import { check, code, key, price, type RecordPay, type Settings } from './model';
import { audit, decode, gateway, gatewayKey, secret, status, valid, type DB } from './server';
import { reserveRegional } from './regions';
import { validate } from './office';
const body = z.object({
  token: z.string(),
  code: code.optional(),
  version: z.uuid().optional(),
  razorpay_payment_id: key.optional(),
  razorpay_signature: z.string().optional(),
  razorpay_order_id: key.optional(),
});
function view(r: RecordPay) {
  const q = r.quote;
  return {
    name: r.name,
    description: r.description,
    reference: r.reference,
    currency: r.currency,
    fee: r.fee,
    status: status(r),
    terms: r.terms,
    ordered: !!r.order,
    locked: !!(r.manual || r.coupon || r.order || r.creating),
    processing: !!(r.creating || r.verified) && !r.payment,
    refunded: r.refunded,
    quote: q && {
      subtotal: q.subtotal,
      rate: q.rate,
      discount: q.discount,
      total: q.total,
      until: q.until,
      date: q.date,
      version: q.version,
      markup: q.markup,
    },
  };
}
async function fx(currency: string) {
  const res = await fetch(
    'https://api.frankfurter.dev/v2/rate/' + currency + '/INR?providers=ECB',
    {
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    },
  );
  check(res.ok, 'Exchange rate unavailable. Please retry.');
  const rate = await res.json();
  const age = Date.now() - Date.parse(rate.date);
  check(
    rate.base === currency && rate.quote === 'INR' && age >= -86400000 && age < 5 * 86400000,
    'Exchange rate out of date. Please retry later.',
  );
  return rate;
}
export async function checkout(db: DB, action: string, data: unknown) {
  const x = body.parse(data);
  const id = decode(x.token);
  const ref = db.doc('payRequests/' + id);
  const before = (await ref.get()).data() as RecordPay;
  check(before, 'Link unavailable.');
  if (action === 'read') return view(before);
  if (action === 'verify') {
    check(
      before.order &&
        x.razorpay_order_id === before.order &&
        x.razorpay_payment_id &&
        valid(
          before.order + '|' + x.razorpay_payment_id,
          secret('RAZORPAY_KEY_SECRET'),
          x.razorpay_signature || '',
        ),
      'Payment could not be verified.',
    );
    return db.runTransaction(async (t) => {
      const r = (await t.get(ref)).data() as RecordPay;
      if (!r.payment && !r.verified) {
        t.update(ref, { verified: x.razorpay_payment_id });
        audit(db, t, id, 'checkout', 'Signature verified', { payment: x.razorpay_payment_id });
        r.verified = x.razorpay_payment_id;
      }
      return view(r);
    });
  }
  const reviewing = action === 'quote';
  check(reviewing || action === 'order');
  const rate = reviewing ? await fx(before.currency) : null;
  const r = await db.runTransaction(async (t) => {
    const row = (await t.get(ref)).data() as RecordPay;
    check(
      ['Pending', 'Failed'].includes(status(row)) && !row.creating && !row.verified,
      'This request is no longer available. Refresh to check its status.',
    );
    if (reviewing) {
      check(!row.region);
      check(
        !row.order && (!x.code || (!row.coupon && !row.manual)),
        'A discount is already applied.',
      );
      const cfg = (await t.get(db.doc('payConfig/current'))).data() as Settings;
      const selected = row.coupon || x.code || '';
      const discount = await validate(db, t, row, selected);
      const quote = {
        ...price(row.fee, discount, rate.rate, cfg.markup),
        markup: cfg.markup,
        until: Math.min(row.expires, Date.now() + cfg.minutes * 60000),
        discount,
        version: crypto.randomUUID(),
        code: selected,
        date: rate.date,
      };
      t.update(ref, { quote });
      audit(db, t, id, 'customer', 'Quoted', quote);
      return { ...row, quote };
    }
    const q = row.quote;
    check(
      q && q.version === x.version && q.until > Date.now(),
      'Quote changed or expired. Review the amount again.',
    );
    if (!row.order) {
      gatewayKey();
      secret('RAZORPAY_KEY_SECRET');
      const discount = row.region
        ? await reserveRegional(db, t, row)
        : await validate(db, t, row, q.code, true);
      check(discount === q.discount, 'Discount changed. Review a new quote.');
      t.update(ref, { creating: true });
      audit(db, t, id, 'customer', 'Order reserved', q);
    }
    return row;
  });
  if (reviewing) return view(r);
  const amount = r.quote!.total;
  if (!r.order) {
    const order = await gateway('orders', {
      amount,
      currency: 'INR',
      receipt: id,
      partial_payment: false,
    });
    check(
      order.amount === amount &&
        order.currency === 'INR' &&
        order.receipt === id &&
        key.safeParse(order.id).success,
    );
    await db.runTransaction(async (t) => {
      const current = (await t.get(ref)).data();
      check(current?.creating && !current.order);
      t.create(db.doc('payOrders/' + order.id), { id });
      t.update(ref, { creating: false, order: order.id });
      audit(db, t, id, 'gateway', 'Order created', { order: order.id, amount });
    });
    r.order = order.id;
  }
  check(r.quote!.until > Date.now(), 'Quote expired.');
  return { order_id: r.order, key: gatewayKey(), amount, currency: 'INR' };
}
