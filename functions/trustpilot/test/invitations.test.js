import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { handleBooking, sendAfsEmail } from '../invitations.js';
import { invitationLedger } from '../ledger.js';

const startAt = '2026-12-07T00:00:00Z';
const occurredAt = Date.parse(startAt) + 1000;
const config = { startAt, from: 'crm@example.com', to: 'afs@example.net' };
const retryDeadline = occurredAt + 23 * 60 * 60 * 1000;

test('ignores unchanged outcomes, deletion, pending bookings, and events before activation', async () => {
  const cases = [
    { previous: { bookingStatus: 'Confirmed' }, booking: { bookingStatus: 'Confirmed' } },
    { previous: { bookingStatus: 'Confirmed' }, booking: { bookingStatus: 'Cancelled' } },
    { previous: { bookingStatus: 'Confirmed' } },
    { booking: { bookingStatus: 'Pending Confirmation' } },
    { booking: { bookingStatus: 'Confirmed' }, occurredAt: occurredAt - 2000 },
    { booking: { bookingStatus: 'Confirmed' }, config: { startAt: 'disabled' } },
  ];
  for (const input of cases) {
    await handleBooking({ config, occurredAt, ...input });
  }
});

test('Resend transport uses the stable key and distinguishes retryable and permanent errors', async () => {
  const message = { from: config.from, to: [config.to] };
  const send = (status, body) => sendAfsEmail(message, 'booking-1', 'synthetic', async (url, request) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(request.headers['Idempotency-Key'], 'booking-1');
    assert.deepEqual(JSON.parse(request.body), message);
    return new Response(JSON.stringify(body), { status });
  });
  assert.deepEqual(await send(200, { id: 'mail-id' }), { messageId: 'mail-id' });
  assert.deepEqual(await send(403, { message: 'private' }), { issue: 'email_http_403' });
  assert.deepEqual(await send(409, { name: 'invalid_idempotent_request' }), { issue: 'email_http_409' });
  await assert.rejects(send(409, { name: 'concurrent_idempotent_requests' }), /retryable/);
  await assert.rejects(send(503, {}), /retryable/);
  await assert.rejects(send(429, {}), /retryable/);
  await assert.rejects(send(200, {}), /retryable/);
  await assert.rejects(sendAfsEmail(message, 'booking-1', 'synthetic', async () => { throw new Error('private'); }), /could not connect/);
});

const emulator = /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '');
const app = emulator ? initializeApp({ projectId: 'demo-hearthaway-qa' }) : null;
const db = app ? getFirestore(app) : null;
after(async () => {
  if (db) await db.terminate();
  if (app) await deleteApp(app);
});

async function fixture({ collection = 'students', email = 'student@example.com', byDocumentId = false } = {}) {
  const id = randomUUID();
  const documentId = `student-${id}`;
  const humanId = `HA-TEST-${id}`;
  const ref = db.collection(collection).doc(documentId);
  await ref.set({ studentId: humanId, fullName: 'Synthetic </script>', email });
  return {
    ref,
    input: {
      booking: { bookingStatus: 'Confirmed', studentId: byDocumentId ? documentId : humanId },
      occurredAt,
      bookingPath: `bookings/${id}`,
      config,
      ledger: invitationLedger(db),
      now: () => occurredAt,
    },
  };
}

test('concurrent delivery and a later replay create one email for a confirmed booking', { skip: !emulator }, async () => {
  const { input } = await fixture();
  const deliveries = new Map();
  const send = async (message, key) => {
    if (!deliveries.has(key)) deliveries.set(key, message);
    assert.deepEqual(deliveries.get(key), message);
    return { messageId: 'synthetic-mail' };
  };
  await Promise.all(Array.from({ length: 3 }, () => handleBooking({ ...input, send })));
  await handleBooking({ ...input, send: async () => assert.fail('Submitted booking must never resend') });
  assert.equal(deliveries.size, 1);
  const [[key, message]] = deliveries;
  assert.deepEqual(message.to, ['afs@example.net']);
  assert.equal(message.html.match(/<\/script>/g).length, 1);
  const payload = JSON.parse(message.html.match(/>(.+)</)[1]);
  assert.deepEqual(payload, { recipientName: 'Synthetic </script>', recipientEmail: 'student@example.com', referenceId: key });
  const ledger = (await db.collection('trustpilotInvitations').doc(key).get()).data();
  assert.deepEqual(Object.keys(ledger).sort(), ['messageId', 'status', 'updatedAt']);
  assert.equal(ledger.status, 'submitted');
});

test('cancelled bookings use the same path, including archived students and document IDs', { skip: !emulator }, async () => {
  const { input } = await fixture({ collection: 'archivedStudents', byDocumentId: true });
  let sent = 0;
  await handleBooking({
    ...input,
    previous: { bookingStatus: 'Pending Confirmation' },
    booking: { ...input.booking, bookingStatus: 'Cancelled' },
    send: async () => { sent++; return { messageId: 'synthetic-mail' }; },
  });
  assert.equal(sent, 1);
});

test('ambiguous failures retry with an identical payload and expire without another send', { skip: !emulator }, async () => {
  const { input } = await fixture();
  let attempt;
  await assert.rejects(handleBooking({
    ...input,
    send: async (...args) => { attempt = args; throw new Error('Delivery unknown'); },
  }), /unknown/);
  await assert.rejects(handleBooking({
    ...input,
    send: async (...args) => { assert.deepEqual(args, attempt); throw new Error('Still unknown'); },
  }), /unknown/);
  const result = await handleBooking({ ...input, now: () => retryDeadline });
  assert.equal(result.issue, 'retry_window_expired');
});

test('flags invalid contact, payload changes and permanent mail failures', { skip: !emulator }, async () => {
  const invalid = await fixture({ email: '' });
  assert.equal((await handleBooking(invalid.input)).issue, 'missing_or_ambiguous_student_contact');

  const changed = await fixture();
  await assert.rejects(handleBooking({ ...changed.input, send: async () => { throw new Error('unknown'); } }), /unknown/);
  await changed.ref.update({ email: 'new@example.net' });
  assert.equal((await handleBooking(changed.input)).issue, 'trigger_payload_changed');

  const rejected = await fixture();
  const result = await handleBooking({ ...rejected.input, send: async () => ({ issue: 'email_http_403' }) });
  assert.equal(result.issue, 'email_http_403');
  assert.equal((await handleBooking(rejected.input)).issue, 'email_http_403');
});

test('honors a normalized email suppression before any send', { skip: !emulator }, async () => {
  const email = `${randomUUID()}@example.com`;
  const { input } = await fixture({ email: email.toUpperCase() });
  const hash = createHash('sha256').update(email).digest('hex');
  await db.collection('trustpilotSuppressions').doc(hash).set({});
  assert.equal(await handleBooking(input), undefined);
});
