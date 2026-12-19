import { captureRegional } from './regions';
import { audit, hash, secret, valid, type DB } from './server';
import { check, key, type RecordPay } from './model';
export async function webhook(db: DB, raw: string, signature: string) {
  check(valid(raw, secret('RAZORPAY_WEBHOOK_SECRET'), signature), 'Invalid signature.');
  const { event, payload } = JSON.parse(raw);
  const refund = ['refund.processed', 'refund.failed'].includes(event);
  if (!refund && !['payment.captured', 'payment.failed', 'order.paid'].includes(event)) return {};
  const entity = refund ? payload.refund.entity : payload.payment.entity;
  const payment = key.parse(refund ? entity.payment_id : entity.id);
  const index = refund ? 'payTransactions/' + payment : 'payOrders/' + key.parse(entity.order_id);
  const mapped = (await db.doc(index).get()).data();
  // Other Razorpay orders in the same account do not belong to this app.
  if (!mapped) {
    // An unrelated refund must not cause retries across a shared account.
    if (refund && entity.notes?.hearthawayRequest) throw Error('Awaiting capture');
    return {};
  }
  const id = mapped.id;
  const ref = db.doc('payRequests/' + id);
  return db.runTransaction(async (t) => {
    const dedup = db.doc(
      'payEvents/' +
        hash(
          (refund ? event : event === 'payment.failed' ? 'failure' : 'capture') +
            '/' +
            key.parse(entity.id),
        ),
    );
    const [seen, request] = await t.getAll(dedup, ref);
    if (seen.exists) return {};
    const r = request.data() as RecordPay & { refundReceipt?: string };
    const q = r.quote!;
    check(entity.currency === 'INR' && Number.isSafeInteger(entity.amount) && entity.amount > 0);
    const at = Date.now();
    const details = { payment, amount: entity.amount, entity: entity.id, previous: r.status };
    if (refund) {
      check(r.payment === payment);
      const success = event === 'refund.processed';
      check(entity.status === (success ? 'processed' : 'failed'));
      const refunded = r.refunded + (success ? entity.amount : 0);
      check(refunded <= q.total);
      const done = refunded === q.total;
      const matches = r.pending && r.refundReceipt === entity.receipt;
      t.update(ref, {
        refunded,
        status: success ? (done ? 'Refunded' : 'Partially refunded') : r.status,
        pending: matches ? 0 : r.pending || 0,
        refundStatus: r.pending && !matches ? 'Pending' : success ? 'Processed' : 'Failed',
      });
    } else {
      check(entity.order_id === r.order && entity.amount === q.total);
      if (event === 'payment.failed') {
        check(entity.status === 'failed');
        if (!r.payment && !['Expired', 'Cancelled'].includes(r.status))
          t.update(ref, {
            status: 'Failed',
            failedPayment: payment,
            ...(r.verified === payment && { verified: '' }),
          });
      } else {
        check(entity.status === 'captured' && entity.captured === true && !r.payment);
        await captureRegional(db, t, r);
        t.create(db.doc('payTransactions/' + payment), { id, order: r.order, at, amount: q.total });
        t.update(ref, {
          payment,
          paid: at,
          status: 'Paid',
          late: at > q.until || ['Cancelled', 'Expired'].includes(r.status),
        });
      }
    }
    t.create(dedup, { id, event, at });
    audit(db, t, id, 'razorpay', event, details);
    return {};
  });
}
