import { z } from 'zod';
import { audit, link, decode, secret, staff, status, type DB, gateway, gatewayKey } from './server';
import {
  key,
  service,
  coupon,
  issue,
  settings,
  check,
  discount,
  type RecordPay,
  type Coupon,
  type Sale,
  type Service,
} from './model';
import type { Transaction } from 'firebase-admin/firestore';
type Actor = Awaited<ReturnType<typeof staff>>;
export const initial = {
  id: 'support',
  name: 'Accommodation support',
  GBP: 30000,
  EUR: 30000,
  AUD: null,
};
export const defaults = { minutes: 15, markup: 0, terms: '' };
export async function validate(db: DB, t: Transaction, s: Sale, code: string, reserve = false) {
  if (!code) return discount(s);
  const ref = db.doc('payCoupons/' + code);
  const customer = ref.collection('usage').doc(s.student);
  const [doc, usage] = await t.getAll(ref, customer);
  const c = doc.data() as Coupon & { used: number };
  check(c && (s.coupon === code || !c.private), 'This code is invalid, expired or unavailable.');
  const count = usage.data()?.count || 0;
  const value = discount(s, c, c.used, count);
  if (s.coupon && s.issuedDiscount !== undefined)
    check(value === s.issuedDiscount, 'The agreed discount has changed. Please contact support.');
  if (reserve) {
    t.update(ref, { used: c.used + 1 });
    t.set(customer, { count: count + 1 });
  }
  return value;
}
export async function office(db: DB, a: Actor, action: string, data: unknown) {
  const { uid, admin, role } = a;
  const sales = role === 'management';
  const requests = db.collection('payRequests');
  if (action === 'list') {
    const [rows, services, codes, cfg, limits] = await Promise.all([
      (sales ? requests.where('seller', '==', uid) : requests).get(),
      db.collection('payServices').get(),
      db.collection('payCoupons').get(),
      db.doc('payConfig/current').get(),
      admin
        ? db.collection('paySellers').get()
        : db.collection('paySellers').where('id', '==', uid).get(),
    ]);
    const catalog = services.docs.map((d) => d.data());
    if (!catalog.some((s) => s.id === initial.id)) catalog.push(initial);
    return {
      role,
      uid,
      rows: rows.docs
        .map((d) => {
          const r = d.data() as RecordPay;
          return { ...r, status: status(r), url: secretOrigin() + '/p/' + link(r.nonce) };
        })
        .sort((x, y) => y.created - x.created),
      services: catalog,
      coupons: codes.docs
        .map((d) => d.data())
        .filter((c) => !sales || ((!c.seller || c.seller === uid) && c.active)),
      settings: cfg.data() || defaults,
      limits: limits.docs.map((d) => d.data()),
    };
  }
  if (action === 'history') {
    const { id } = z.object({ id: key }).parse(data);
    const r = (await requests.doc(id).get()).data();
    check(r && (!sales || r.seller === uid));
    return (await db.collection('payAudit').where('id', '==', id).get()).docs
      .map((d) => d.data())
      .sort((x, y) => y.at - x.at);
  }
  if (action === 'issue') {
    const x = issue.parse(data);
    const nonce = x.nonce.replaceAll('-', '');
    const id = decode(link(nonce));
    secretOrigin();
    return db.runTransaction(async (t) => {
      const [existing, student, svc, cfg, rule] = await t.getAll(
        requests.doc(id),
        db.doc('students/' + x.student),
        db.doc('payServices/' + x.service),
        db.doc('payConfig/current'),
        db.doc('paySellers/' + uid),
      );
      if (existing.exists) {
        check(existing.get('seller') === uid);
        return { id };
      }
      const p = student.data();
      check(
        p?.studentId && p.firstName && p.archivalStatus !== 'Archived' && p.leadStatus !== 'Inactive',
        'Select an active student.',
      );
      const catalog = (svc.data() ?? (x.service === initial.id ? initial : null)) as Service | null;
      check(catalog && catalog[x.currency], 'Set this service price first.');
      const terms = cfg.data()?.terms;
      check(terms, 'An administrator must configure payment and refund terms first.');
      const fee = catalog[x.currency]!;
      check(!x.fee || admin, 'Only administrators may override fees.');
      let reference = x.reference;
      if (x.booking) {
        check(!sales);
        const booking = (await t.get(db.doc('bookings/' + x.booking))).data();
        check(
          booking && booking.studentId === p.studentId && booking.archivalStatus !== 'Archived',
          'Booking mismatch.',
        );
        reference = booking.bookingReference || x.reference;
      }
      const r: RecordPay = {
        id,
        nonce,
        student: x.student,
        studentId: p.studentId,
        name: p.firstName,
        seller: uid,
        booking: x.booking || '',
        reference,
        description: catalog.name,
        service: x.service,
        currency: x.currency,
        fee: x.fee ?? fee,
        coupon: x.coupon || '',
        manual: x.manual,
        limit: admin ? 9999 : (rule.data()?.limit ?? 0),
        status: 'Pending',
        created: Date.now(),
        expires: Date.now() + x.hours * 3600000,
        terms,
        refunded: 0,
        refundStatus: 'None',
      };
      const reduction = await validate(db, t, r, r.coupon);
      r.issuedDiscount = reduction;
      t.create(requests.doc(id), r);
      audit(db, t, id, uid, 'Issued', { ...r, discount: reduction });
      return { id };
    });
  }
  check(admin, 'Administrator access required.');
  if (['cancel', 'expire', 'refund'].includes(action)) {
    const { id, amount } = z
      .object({ id: key, amount: z.number().int().positive().optional() })
      .parse(data);
    const ref = requests.doc(id);
    const receipt = crypto.randomUUID().replaceAll('-', '');
    const payment = await db.runTransaction(async (t) => {
      const r = (await t.get(ref)).data() as RecordPay;
      check(r);
      if (action === 'refund') {
        gatewayKey();
        check(
          r.payment && !r.pending && amount && amount <= r.quote!.total - r.refunded,
          'Check the remaining balance or pending refund.',
        );
        t.update(ref, { pending: amount, refundStatus: 'Pending', refundReceipt: receipt });
        audit(db, t, id, uid, 'Refund requested', { amount, receipt });
        return r.payment;
      }
      check(!r.payment && !r.creating && !r.verified);
      t.update(ref, { status: action === 'cancel' ? 'Cancelled' : 'Expired' });
      audit(db, t, id, uid, action, { order: r.order || null });
    });
    if (payment) {
      const result = await gateway('payments/' + payment + '/refund', {
        amount,
        receipt,
        speed: 'normal',
        notes: { hearthawayRequest: id },
      });
      check(result.payment_id === payment && result.amount === amount);
      await db.runTransaction(async (t) =>
        audit(db, t, id, uid, 'Refund submitted', { refund: result.id, receipt }),
      );
    }
    return {};
  }
  return db.runTransaction(async (t) => {
    let path: string, values: object;
    if (action === 'coupon') {
      const c = coupon.parse(data);
      path = 'payCoupons/' + c.code;
      const old = (await t.get(db.doc(path))).data();
      values = { ...c, used: old?.used ?? 0, createdBy: old?.createdBy ?? uid };
    } else if (action === 'service') {
      const s = service.parse(data);
      path = 'payServices/' + s.id;
      values = s;
    } else if (action === 'limit') {
      const rule = z.object({ id: key, limit: z.number().int().min(0).max(9999) }).parse(data);
      check((await t.get(db.doc('users/' + rule.id))).exists, 'Unknown user.');
      path = 'paySellers/' + rule.id;
      values = rule;
    } else {
      check(action === 'settings');
      path = 'payConfig/current';
      values = settings.parse(data);
    }
    t.set(db.doc(path), values);
    audit(db, t, path, uid, action, values);
    return {};
  });
}
function secretOrigin() {
  const url = new URL(
    process.env.NEXT_PUBLIC_FIREBASE_MODE === 'production'
      ? 'https://pay.hearthaway.com'
      : secret('PAY_ORIGIN'),
  );
  check(url.protocol === 'https:' || url.hostname === '127.0.0.1');
  if (process.env.NEXT_PUBLIC_FIREBASE_MODE !== 'production')
    check(url.hostname !== 'pay.hearthaway.com');
  return url.origin;
}
