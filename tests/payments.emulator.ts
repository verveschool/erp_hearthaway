import test from 'node:test';
import { NextRequest } from 'next/server';
import { middleware } from '../middleware';
import assert from 'node:assert/strict';
import { price, discount, type Sale, type Coupon } from '../lib/pay/model';
import { connect, link, decode, sign } from '../lib/pay/server';
import { office } from '../lib/pay/office';
import { checkout } from '../lib/pay/checkout';
import { webhook } from '../lib/pay/webhook';

const sale: Sale = {
  student: 'fixture',
  studentId: 'HA-2026-111111',
  seller: 'seller',
  service: 'support',
  currency: 'EUR',
  fee: 30000,
  manual: 0,
  limit: 1000,
  coupon: 'WELCOME10',
};
const c: Coupon = {
  code: 'WELCOME10',
  kind: 'percent',
  name: 'Welcome',
  value: 1000,
  active: true,
  private: true,
  currencies: ['EUR'],
  services: ['support'],
  max: 1,
  per: 1,
  student: 'fixture',
  seller: 'seller',
  start: 0,
  end: Date.now() + 60000,
};
test('independent prices, rounding and bps markup', () => {
  assert.deepEqual(price(30000, discount(sale, c), 100, 0), {
    subtotal: 27000,
    rate: 100000000,
    total: 2700000,
  });
  assert.equal(price(101, 0, 100, 100).total, 10201);
  assert.equal(discount(sale, { ...c, kind: 'fixed', value: 125 }), 125);
});
test('coupon boundaries and sales limits', () => {
  for (const patch of [
    { student: 'other' },
    { seller: 'other' },
    { currency: 'AUD' as const },
    { manual: 1 },
    { limit: 999 },
    { service: 'other' },
  ])
    assert.throws(() => discount({ ...sale, ...patch }, c));
  for (const patch of [{ end: 1 }, { active: false }, { start: Date.now() + 30000 }])
    assert.throws(() => discount(sale, { ...c, ...patch }));
  assert.throws(() => discount(sale, c, 1));
  assert.throws(() => discount(sale, c, 0, 1));
});
test('Firestore order, redemption, signature, event and refund invariants', async (t) => {
  Object.assign(process.env, {
    NEXT_PUBLIC_FIREBASE_MODE: 'emulator',
    PAY_ORIGIN: 'http://127.0.0.1:4329',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:49199',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:48081',
    PAY_TOKEN_SECRET: 'local-tests-only-'.repeat(3),
    RAZORPAY_KEY_ID: 'rzp_test_local',
    RAZORPAY_KEY_SECRET: 'fixture',
    RAZORPAY_WEBHOOK_SECRET: 'hook',
  });
  const { db } = connect();
  const suffix = crypto.randomUUID().slice(0, 8);
  const code = 'SAVE' + suffix.toUpperCase();
  const admin = { admin: true, role: 'admin', uid: 'seller' };
  const rep = { ...admin, admin: false, role: 'management' };
  await db.doc('students/fixture').set({ firstName: 'Test', studentId: sale.studentId });
  await office(db, admin, 'settings', { minutes: 15, markup: 0, terms: 'Fixture terms only.' });
  await office(db, admin, 'coupon', { ...c, code });
  await assert.rejects(office(db, rep, 'settings', {}));
  const issue = (coupon?: string) => ({
    student: 'fixture',
    currency: 'EUR',
    reference: 'TEST',
    hours: 24,
    service: 'support',
    nonce: crypto.randomUUID(),
    coupon,
  });
  await assert.rejects(office(db, rep, 'issue', issue(code)));
  await assert.rejects(office(db, admin, 'issue', { ...issue(), student: 'unknown' }));
  await assert.rejects(office(db, admin, 'issue', { ...issue(), currency: 'AUD' }));
  const create = async (coupon?: string) => {
    const payload = issue(coupon);
    const { id } = (await office(db, admin, 'issue', payload)) as { id: string };
    assert.deepEqual(await office(db, admin, 'issue', payload), { id });
    const token = link(payload.nonce.replaceAll('-', ''));
    assert(!token.includes(id));
    return token;
  };
  const [x, y, z] = await Promise.all([create(code), create(code), create()]);
  assert.throws(() => decode(x + 'x'));
  let orders = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.includes('frankfurter'))
      return Response.json({
        date: new Date().toISOString().slice(0, 10),
        base: 'EUR',
        quote: 'INR',
        rate: 100,
      });
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/refund'))
      return Response.json({ ...body, payment_id: 'pay_' + suffix, id: 'rfnd_' + suffix });
    orders++;
    return Response.json({ ...body, id: 'order_' + suffix });
  });
  const run = (token: string, action: string, extra: object = {}) =>
    checkout(db, action, { token, ...extra });
  await assert.rejects(run(z, 'quote', { code }));
  await assert.rejects(run(x, 'quote', { code }));
  const q = async (token: string) => {
    const row = (await run(token, 'quote')) as { quote: { version: string } };
    assert(!JSON.stringify(row).includes(code));
    return { token, version: row.quote.version, amount: 1 };
  };
  const old = await q(x);
  const [a, b] = await Promise.all([q(x), q(y)]);
  await assert.rejects(checkout(db, 'order', old));
  const results = await Promise.allSettled([a, b].map((v) => checkout(db, 'order', v)));
  assert.equal(results.filter((v) => v.status === 'fulfilled').length, 1);
  const winner = results[0].status === 'fulfilled' ? a : b;
  const { order_id, amount } = (await checkout(db, 'order', winner)) as {
    order_id: string;
    amount: number;
  };
  assert.equal(orders, 1);
  assert.equal(amount, 2700000);
  const id = decode(winner.token);
  const read = async () => (await db.doc('payRequests/' + id).get()).data()!;
  const payment = 'pay_' + suffix;
  const callback = {
    razorpay_order_id: order_id,
    razorpay_payment_id: payment,
    razorpay_signature: sign(order_id + '|' + payment, 'fixture'),
  };
  await assert.rejects(run(winner.token, 'verify', { ...callback, razorpay_signature: 'abc' }));
  await run(winner.token, 'verify', callback);
  assert.equal((await read()).status, 'Pending');
  const send = (event: string, entity: object, secret = 'hook') => {
    const raw = JSON.stringify({
      event,
      payload: { [event.startsWith('refund') ? 'refund' : 'payment']: { entity } },
    });
    return webhook(db, raw, sign(raw, secret));
  };
  const entity = { id: payment, amount, order_id, currency: 'INR', status: 'captured', captured: true };
  await assert.rejects(send('payment.captured', entity, 'wrong'));
  await assert.rejects(send('payment.captured', { ...entity, amount: 1 }));
  await Promise.all([send('payment.captured', entity), send('order.paid', entity)]);
  await send('payment.failed', { ...entity, id: 'pay_old_' + suffix, status: 'failed' });
  assert.equal((await read()).status, 'Paid');
  await assert.rejects(checkout(db, 'order', winner));
  await office(db, admin, 'refund', { id, amount: 100 });
  await assert.rejects(office(db, admin, 'refund', { id, amount: 100 }));
  const refund = {
    payment_id: payment,
    id: 'rfnd_' + suffix,
    receipt: (await read()).refundReceipt,
    currency: 'INR',
    amount: 100,
    status: 'processed',
  };
  await send('refund.processed', refund);
  await send('refund.processed', refund);
  assert.equal((await read()).refunded, 100);
  assert.equal((await read()).status, 'Partially refunded');
  await send('refund.processed', { ...refund, id: refund.id + '2', amount: amount - 100 });
  assert.equal((await read()).status, 'Refunded');
  await office(db, admin, 'cancel', { id: decode(z) });
  await assert.rejects(q(z));
});

test('payment hostname serves only checkout, gateway endpoints and public assets', () => {
  const route = (path: string, host = 'pay.hearthaway.com') =>
    middleware(new NextRequest('http://127.0.0.1:4329' + path, { headers: { host } }));
  for (const path of ['/', '/collections', '/sales', '/api/pay/list', '/api/store', '/api/pay/refund']) {
    assert.equal(route(path).status, 404);
  }
  for (const path of [
    '/pay/logo.png',
    '/brand/manrope/latin.woff2',
    '/api/pay/read',
    '/api/pay/webhook',
    '/p/example',
  ]) {
    assert.equal(route(path).status, 200);
  }
  assert.equal(route('/p/example').headers.get('referrer-policy'), 'no-referrer');
  assert.equal(route('/collections', 'localhost').status, 200);
});
