// Run one supervised instance on a trusted host. All database clients use the explicit named database.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getAuth } from 'firebase-admin/auth';
import { deliver, occurrence, occurrenceId } from './delivery.mjs';

const { REMINDER_PROJECT_ID: projectId, REMINDER_DATABASE_ID: databaseId } = process.env;
if (!projectId || !databaseId) throw new Error('Set REMINDER_PROJECT_ID and REMINDER_DATABASE_ID.');
const app = initializeApp({ projectId });
const db = getFirestore(app, databaseId);
const devices = new Map();
const owners = new Map();
const services = { db, auth: getAuth(app), send: message => getMessaging(app).send(message) };
const leaseMs = 120_000;

function fatal(error) {
  console.error('Reminder listener stopped:', error.code || 'unknown');
  process.exit(1); // The process supervisor reconnects and catches up from Firestore.
}

function syncOwners() {
  const wanted = new Set([...devices.values()].map(device => device.uid));
  for (const [uid, listeners] of owners) {
    if (wanted.has(uid)) continue;
    for (const listener of listeners) listener.stop();
    owners.delete(uid);
  }
  for (const uid of wanted) {
    if (owners.has(uid)) continue;
    const listeners = ['leadOwnerId', 'assignedSalesExecutiveId'].map(field => {
      const leads = new Map();
      const stop = db.collection('students').where(field, '==', uid).onSnapshot(snapshot => {
        for (const change of snapshot.docChanges()) {
          if (change.type === 'removed') leads.delete(change.doc.id);
          else leads.set(change.doc.id, change.doc.data());
        }
      }, fatal);
      return { leads, stop };
    });
    owners.set(uid, listeners);
  }
}

db.collection('phoneReminderDevices').onSnapshot(snapshot => {
  for (const change of snapshot.docChanges()) {
    if (change.type === 'removed') devices.delete(change.doc.id);
    else devices.set(change.doc.id, change.doc.data());
  }
  syncOwners();
}, fatal);

let seen = new Set();
let retry = new Map();
async function tick() {
  const outstanding = new Set();
  for (const [deviceId, device] of devices) {
    for (const { leads } of owners.get(device.uid) || []) {
      for (const [leadId, lead] of leads) {
        const due = occurrence(lead, device, Date.now());
        if (due === undefined) continue;
        const id = occurrenceId(leadId, deviceId, due);
        if (outstanding.has(id)) continue;
        outstanding.add(id);
        if (seen.has(id) || (retry.get(id) || 0) > Date.now()) continue;
        try {
          if (await deliver(services, leadId, deviceId, device, due, id)) seen.add(id);
        } catch (error) {
          console.error('Reminder delivery deferred:', error.code || 'unknown');
        }
        if (!seen.has(id)) retry.set(id, Date.now() + leaseMs);
      }
    }
  }
  seen = new Set([...seen].filter(id => outstanding.has(id)));
  retry = new Map([...retry].filter(([id]) => outstanding.has(id)));
  setTimeout(() => tick().catch(fatal), 15_000);
}
await tick();
