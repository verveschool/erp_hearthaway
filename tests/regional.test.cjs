const assert = require('node:assert/strict');
const { catalog, edit, regionalQuote } = require('../.regional-test/lib/pay/regions');
const { checkout } = require('../.regional-test/lib/pay/checkout');
const { webhook } = require('../.regional-test/lib/pay/webhook');
const { sign, staff } = require('../.regional-test/lib/pay/server');
const { randomUUID } = require('node:crypto');
Object.assign(process.env, {
  PAY_TOKEN_SECRET: 'test'.repeat(12),
  RAZORPAY_KEY_ID: 'rzp_test_local',
  RAZORPAY_KEY_SECRET: 'dummy',
  RAZORPAY_WEBHOOK_SECRET: 'fake',
});
// Serial in-memory adapter. Does not exercise Firestore retries or security rules.
let records = new Map(),
  tail = Promise.resolve(),
  calls = 0;
const doc = (path) => ({
  path,
  get: async () => ({ exists: records.has(path), data: () => structuredClone(records.get(path)) }),
});
const db = {
  doc,
  collection: (p) => ({ doc: () => doc(p + '/' + randomUUID()) }),
  getAll: (...args) => Promise.all(args.map((d) => d.get())),
  runTransaction(fn) {
    const task = tail.then(async () => {
      const next = new Map(records);
      const out = await fn({
        get: (d) => d.get(),
        getAll: db.getAll,
        create(d, v) {
          assert(!next.has(d.path));
          next.set(d.path, structuredClone(v));
        },
        set(d, v) {
          next.set(d.path, structuredClone(v));
        },
        update(d, v) {
          assert(next.has(d.path));
          next.set(d.path, { ...next.get(d.path), ...v });
        },
      });
      records = next;
      return out;
    });
    tail = task.catch(() => {});
    return task;
  },
};
global.fetch = async (url, opts) => {
  if (url.includes('frankfurter'))
    return Response.json({
      base: url.split('/').at(-2),
      quote: 'INR',
      rate: 100,
      date: new Date().toISOString().slice(0, 10),
    });
  assert.equal(url, 'https://api.razorpay.com/v1/orders');
  return Response.json({ ...JSON.parse(opts.body), id: 'order_' + ++calls });
};
const admin = { admin: true, uid: 'test' };
const quote = (coupon = '', slug = 'uk') =>
  regionalQuote(db, {
    slug,
    coupon,
    name: 'Test Person',
    email: 'student@example.com',
    phone: '+919000000000',
    fee: 1,
    total: 1,
  });
const order = (x) => checkout(db, 'order', { token: x.token, version: x.quote.version });
async function main() {
  const regions = await catalog(db);
  assert.deepEqual(
    regions.map((r) => r.slug),
    ['uk', 'europe', 'australia', 'asia-pacific', 'north-america', 'uae'],
  );
  assert.deepEqual(regions.map(r => r.fee), [29900, 29900, 59900, 49900, 39900, 139900]);
  assert.deepEqual(regions.map(r => r.currency), ['GBP', 'EUR', 'AUD', 'SGD', 'USD', 'AED']);
  for (const r of regions) {
    assert.equal((await quote('', r.slug)).quote.subtotal, r.fee);
  }
  for (const slug of ['uk', 'europe', 'north-america']) {
    for (const final of [10000,15000,20000,25000]) {
      const code = 'PRESET_' + slug.toUpperCase().replace('-', '_') + '_' + final;
      await edit(db, admin, 'offer-save', {code,slug,final,end:null,max:1,active:true,revision:''});
      assert.equal((await quote(code, slug)).quote.subtotal, final);
    }
  }
  const disabled = regions.find(r => r.slug === 'australia');
  await edit(db, admin, 'region-save', {...disabled,fee:null});
  await assert.rejects(quote('', 'australia'));
  const current = (await catalog(db)).find(r => r.slug === 'australia');
  await edit(db, admin, 'region-save', {...current,fee:59900});
  assert.equal((await quote('', 'australia')).quote.subtotal,59900);
  await assert.rejects(quote('', 'bad'));
  await assert.rejects(
    staff({ db, auth: { verifyIdToken: async () => null } }, new Request('https://example.com')),
  );
  await assert.rejects(edit(db, { admin: false }, 'region-save', regions[0]));
  for (const [code, final] of Object.entries({
    J2W6NX: 25000,
    V8K3YQ: 20000,
    M4Z9TR: 15000,
    Q7XV2K: 10000,
  })) {
    await edit(db, admin, 'offer-save', {
      code,
      slug: 'uk',
      final,
      end: null,
      max: 1,
      active: true,
      revision: '',
    });
    const x = await quote(code.toLowerCase());
    assert.equal(x.quote.subtotal, final);
    assert.equal(x.quote.total, final * 100);
    await assert.rejects(quote(code, 'europe'));
  }
  const key = 'payRegionalCodes/Q7XV2K';
  const stale = await quote('J2W6NX');
  await edit(db, admin, 'region-save', { ...regions[0], fee: 35000 });
  await assert.rejects(order(stale));
  assert.equal((await quote('J2W6NX')).quote.subtotal, 25000);
  await assert.rejects(edit(db, admin, 'region-save', regions[0]));
  await edit(db, admin, 'offer-save', { ...records.get(key), active: false });
  await assert.rejects(quote('Q7XV2K'));
  await edit(db, admin, 'offer-save', { ...records.get(key), active: true });
  records.get(key).end = Date.now() - 1;
  await assert.rejects(quote('Q7XV2K'));
  records.get(key).end = null;
  const a = await quote('Q7XV2K'),
    b = await quote('Q7XV2K');
  const orders = await Promise.allSettled([order(a), order(b)]);
  assert.equal(orders.filter((o) => o.status === 'fulfilled').length, 1);
  const winner = orders[0].status === 'fulfilled' ? a : b;
  const { order_id, amount } = await order(winner);
  assert.equal(calls, 1);
  assert.equal(records.get(key).held, 1);
  await assert.rejects(checkout(db, 'quote', { token: winner.token }));
  const pid = 'pay_1';
  const verified = await checkout(db, 'verify', {
    token: winner.token,
    razorpay_order_id: order_id,
    razorpay_payment_id: pid,
    razorpay_signature: sign(order_id + '|' + pid, 'dummy'),
  });
  assert.notEqual(verified.status, 'Paid');
  const raw = JSON.stringify({
    event: 'payment.captured',
    payload: {
      payment: {
        entity: { id: pid, order_id, amount, status: 'captured', captured: true, currency: 'INR' },
      },
    },
  });
  const send = (x) => webhook(db, x, sign(x, 'fake'));
  await assert.rejects(webhook(db, raw, 'invalid'));
  await assert.rejects(send(raw.replace('"amount":' + amount, '"amount":1')));
  await send(raw);
  await send(raw);
  assert.equal(records.get(key).held, 0);
  assert.equal(records.get(key).paid, 1);
  assert.equal((await checkout(db, 'read', { token: winner.token })).status, 'Paid');
  await assert.rejects(order(winner));
  console.log(
    'PASS regional pricing, eligibility, coupon limits, order reuse, signature, capture and replay',
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
