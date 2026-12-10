// This suite always uses loopback and replaces FCM with an in-memory transport.
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { deliver, occurrenceId } from './delivery.mjs';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:48081';
const app = initializeApp({ projectId: 'demo-hearthaway-qa' });
const db = getFirestore(app);
const due = Date.now() - 1000;
const phone = { uid: 'owner-fixture', token: 'fixture', enabledAt: Timestamp.fromMillis(due - 10000) };
const student = { studentId: 'HA-2026-100100', leadOwnerId: phone.uid, nextFollowUpAt: new Date(due).toISOString() };
const id = occurrenceId('fixture', 'phone', due);
const profile = db.doc('users/owner-fixture');
const ref = db.doc('students/fixture');
const device = db.doc('phoneReminderDevices/phone');
const receipt = db.doc('phoneReminderReceipts/' + id);
const messages = [];
const services = { db, auth: { getUser: async () => ({ customClaims: { internalRole: 'management' } }) },
  send: async message => { messages.push(message); } };
const send = () => deliver(services, 'fixture', 'phone', phone, due, id);
try {
  await Promise.all([profile.set({}), ref.set(student), device.set(phone), receipt.delete()]);
  await Promise.all([send(), send()]);
  await send();
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].data, { device: 'phone', occurrence: id, student: student.studentId });
  await receipt.delete();
  for (const change of [{nextFollowUpAt:''}, {leadOwnerId:'other'}, {pipelineStage:'Closed Won'},
    {nextFollowUpAt:new Date(due + 99999).toISOString()}]) {
    await ref.set({...student, ...change}); await send();
  }
  await ref.set(student);
  await profile.set({isApproved:false}); await send();
  await profile.set({});
  await device.delete(); await send();
  assert.equal(messages.length, 1);
  await device.set(phone);
  services.send = async () => { throw Object.assign(new Error('invalid'), {code:'messaging/registration-token-not-registered'}); };
  await send();
  assert.equal((await device.get()).exists, false);
  console.log('PASS sender: concurrent dispatch, durable deduplication, completion, reschedule, reassignment, revoked consent/access, invalid token cleanup.');
} finally {
  await db.terminate();
  await deleteApp(app);
}
