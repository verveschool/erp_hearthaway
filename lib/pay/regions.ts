import { z } from 'zod';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Transaction } from 'firebase-admin/firestore';
import { check, code, price, type RecordPay } from './model';
import { audit, decode, link, type DB } from './server';

const names = {
  uk: 'United Kingdom',
  europe: 'Europe',
  australia: 'Australia & New Zealand',
  'asia-pacific': 'Asia Pacific',
  'north-america': 'North America',
  uae: 'UAE & Dubai',
};
const region = z.enum(['uk', 'europe', 'australia', 'asia-pacific', 'north-america', 'uae']);
const currency = z.enum(['GBP', 'EUR', 'AUD', 'NZD', 'USD', 'CAD', 'AED', 'SGD', 'HKD', 'INR']);
const amount = z.number().int().min(100).max(10000000);
const revision = z.string().max(40);
const config = z.object({ slug: region, currency, fee: amount.nullable(), revision });
const offer = z.object({
  slug: region,
  code,
  final: amount,
  active: z.boolean(),
  end: z.number().int().positive().nullable(),
  max: z.number().int().positive().max(1000000).nullable(),
  revision,
});
const input = z.object({
  slug: region,
  name: z.string().trim().min(2).max(90),
  email: z.email().max(180),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{7,15}$/),
  coupon: code.or(z.literal('')),
});
type Region = z.infer<typeof config>;
type Offer = z.infer<typeof offer> & { currency: string; held: number; paid: number };
const initial: Region[] = region.options.map((slug, i) => ({
  slug,
  // Approved regional defaults in minor units. Stored admin overrides take precedence.
  fee: [29900, 29900, 59900, 49900, 39900, 139900][i],
  currency: currency.options[[0, 1, 2, 7, 4, 6][i]],
  revision: '',
}));
const refFor = (db: DB, slug: string) => db.doc('payRegions/' + slug);
async function readRegion(db: DB, t: Transaction, slug: string) {
  const doc = await t.get(refFor(db, slug));
  return config.parse(doc.data() ?? initial.find((x) => x.slug === slug));
}
export async function catalog(db: DB) {
  const docs = await db.getAll(...initial.map((x) => refFor(db, x.slug)));
  return docs.map((doc, i) => ({
    ...config.parse(doc.data() ?? initial[i]),
    name: names[initial[i].slug],
  }));
}
export async function edit(
  db: DB,
  actor: { uid: string; admin: boolean },
  action: string,
  data: unknown,
) {
  check(actor.admin, 'Administrator access required.');
  return db.runTransaction(async (t) => {
    const next = randomUUID();
    if (action === 'region-save') {
      const x = config.parse(data),
        before = await readRegion(db, t, x.slug);
      check(before.revision === x.revision, 'Reload the latest prices.');
      const after = { ...x, revision: next };
      t.set(refFor(db, x.slug), after);
      audit(db, t, 'regional', actor.uid, 'Region updated', { before, after });
    } else {
      check(action === 'offer-save');
      const x = offer.parse(data),
        r = await readRegion(db, t, x.slug);
      const ref = db.doc('payRegionalCodes/' + x.code);
      const old = (await t.get(ref)).data() as Offer | undefined;
      check(
        (old?.revision ?? '') === x.revision && (!old || old.slug === x.slug),
        'Code exists or changed. Refresh and retry.',
      );
      check(
        !x.active ||
          (r.fee &&
            x.final < r.fee &&
            (!old || old.currency === r.currency) &&
            (!x.end || x.end > Date.now())),
        'Check price, currency and expiry.',
      );
      check(!x.max || x.max >= (old?.held ?? 0) + (old?.paid ?? 0), 'Limit below usage.');
      const after = {
        ...x,
        currency: old?.currency ?? r.currency,
        revision: next,
        held: old?.held ?? 0,
        paid: old?.paid ?? 0,
      };
      t.set(ref, after);
      audit(db, t, 'regional', actor.uid, 'Coupon updated', { before: old ?? null, after });
    }
    return { ok: true };
  });
}
async function finalAmount(db: DB, t: Transaction, r: Region, key: string, reserve = false) {
  check(r.fee, 'This destination is unavailable.');
  if (!key) return r.fee;
  const ref = db.doc('payRegionalCodes/' + key);
  const o = (await t.get(ref)).data() as Offer;
  check(
    o?.active &&
      o.slug === r.slug &&
      o.currency === r.currency &&
      o.final > 0 &&
      o.final < r.fee &&
      (!o.end || o.end > Date.now()) &&
      (!o.max || o.held + o.paid < o.max),
    'Coupon invalid, expired or unavailable.',
  );
  if (reserve) t.update(ref, { held: o.held + 1 });
  return o.final;
}
export async function reserveRegional(db: DB, t: Transaction, row: RecordPay) {
  const r = await readRegion(db, t, row.region!);
  check(
    r.revision === row.revision && r.currency === row.currency && r.fee === row.fee,
    'Price changed. Review again.',
  );
  const subtotal = await finalAmount(db, t, r, row.quote!.code, true);
  check(subtotal === row.quote!.subtotal, 'Coupon changed. Review again.');
  return row.fee - subtotal;
}
export async function captureRegional(db: DB, t: Transaction, row: RecordPay) {
  if (!row.region || !row.quote?.code) return;
  const ref = db.doc('payRegionalCodes/' + row.quote.code);
  const o = (await t.get(ref)).data() as Offer;
  check(o?.held > 0);
  t.update(ref, { held: o.held - 1, paid: o.paid + 1 });
}
export async function regionalQuote(db: DB, data: unknown) {
  const x = input.parse(data);
  const before = await db.runTransaction(async (t) => {
    const r = await readRegion(db, t, x.slug);
    await finalAmount(db, t, r, x.coupon);
    return r;
  });
  let rate = 1,
    date = new Date().toISOString().slice(0, 10);
  if (before.currency !== 'INR') {
    const res = await fetch('https://api.frankfurter.dev/v2/rate/' + before.currency + '/INR', {
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    });
    check(res.ok, 'Exchange rate unavailable.');
    const fx = await res.json();
    const age = Date.now() - Date.parse(fx.date);
    check(
      fx.base === before.currency && fx.quote === 'INR' && age >= 0 && age < 5 * 86400000,
      'Exchange rate unavailable.',
    );
    rate = fx.rate;
    date = fx.date;
  }
  const nonce = randomBytes(16).toString('hex'),
    token = link(nonce),
    id = decode(token);
  return db.runTransaction(async (t) => {
    const r = await readRegion(db, t, x.slug);
    check(r.revision === before.revision && r.fee, 'Review the updated price.');
    const subtotal = await finalAmount(db, t, r, x.coupon);
    const now = Date.now(),
      discount = r.fee - subtotal;
    const quote = {
      ...price(r.fee, discount, rate, 0),
      discount,
      code: x.coupon,
      date,
      until: now + 900000,
      version: randomUUID(),
      markup: 0,
    };
    const reference = 'HA-' + id.slice(0, 12).toUpperCase();
    const row = {
      region: r.slug,
      revision: r.revision,
      fee: r.fee,
      currency: r.currency,
      quote,
      id,
      nonce,
      reference,
      description: names[r.slug] + ' accommodation support',
      name: x.name,
      email: x.email,
      phone: x.phone,
      created: now,
      expires: quote.until,
      status: 'Pending',
      terms: '',
      booking: '',
      student: '',
      studentId: '',
      seller: 'public',
      service: 'regional',
      limit: 0,
      manual: 0,
      coupon: x.coupon,
      refunded: 0,
      refundStatus: '',
    };
    t.create(db.doc('payRequests/' + id), row);
    audit(db, t, id, 'customer', 'Regional quote', { reference, quote });
    return { token, reference, quote, fee: r.fee, currency: r.currency };
  });
}
