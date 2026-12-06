import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { isEmail } from './invitations.js';

async function findStudent(db, transaction, studentId) {
  if (typeof studentId !== 'string' || !studentId.trim() || studentId.includes('/')) return;
  const collections = ['students', 'archivedStudents'].map((name) => db.collection(name));
  const direct = await transaction.getAll(...collections.map((collection) => collection.doc(studentId)));
  const byId = await Promise.all(collections.map((collection) =>
    transaction.get(collection.where('studentId', '==', studentId).limit(2))));
  const matches = new Map(
    [...direct.filter((entry) => entry.exists), ...byId.flatMap((results) => results.docs)]
      .map((entry) => [entry.ref.path, entry]),
  );
  if (matches.size === 1) return matches.values().next().value.data();
}

async function getRecipient(db, transaction, studentId) {
  const student = await findStudent(db, transaction, studentId);
  const email = typeof student?.email === 'string' ? student.email.trim() : '';
  if (!isEmail(email)) return;
  const name = typeof student.fullName === 'string' ? student.fullName.trim() : '';
  return { email, name: name || 'Student' };
}

export function invitationLedger(db) {
  const invitations = db.collection('trustpilotInvitations');

  return {
    reserve(referenceId, { studentId, expired, settings }) {
      const ref = invitations.doc(referenceId);
      return db.runTransaction(async (transaction) => {
        const existing = (await transaction.get(ref)).data();
        if (existing && existing.status !== 'pending') return existing;

        const recipient = expired ? undefined : await getRecipient(db, transaction, studentId);
        let result;
        if (expired) {
          result = { status: 'needs_review', issue: 'retry_window_expired' };
        } else if (!recipient) {
          result = { status: 'needs_review', issue: 'missing_or_ambiguous_student_contact' };
        }
        const fingerprint = recipient
          ? createHash('sha256').update(JSON.stringify([settings, recipient])).digest('hex')
          : null;
        if (!result && existing && existing.fingerprint !== fingerprint) {
          result = { status: 'needs_review', issue: 'trigger_payload_changed' };
        }
        if (!result) {
          const emailHash = createHash('sha256').update(recipient.email.toLowerCase()).digest('hex');
          const suppression = await transaction.get(db.collection('trustpilotSuppressions').doc(emailHash));
          if (suppression.exists) result = { status: 'suppressed' };
        }

        if (result) {
          transaction.set(ref, { ...result, updatedAt: FieldValue.serverTimestamp() });
          return result;
        }
        if (!existing) {
          transaction.create(ref, { status: 'pending', fingerprint, updatedAt: FieldValue.serverTimestamp() });
        }
        return { status: 'pending', recipient };
      });
    },

    finish(referenceId, { messageId, issue }) {
      const ref = invitations.doc(referenceId);
      return db.runTransaction(async (transaction) => {
        const existing = (await transaction.get(ref)).data();
        if (existing?.status === 'submitted' || (!messageId && existing?.status !== 'pending')) return existing ?? {};
        const result = messageId ? { status: 'submitted', messageId } : { status: 'needs_review', issue };
        transaction.set(ref, { ...result, updatedAt: FieldValue.serverTimestamp() });
        return result;
      });
    },
  };
}
