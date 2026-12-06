import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { warn } from 'firebase-functions/logger';
import { defineSecret, defineString } from 'firebase-functions/params';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { handleBooking, sendAfsEmail } from './invitations.js';
import { invitationLedger } from './ledger.js';

const app = initializeApp();
const database = defineString('TRUSTPILOT_FIRESTORE_DATABASE');
const region = defineString('TRUSTPILOT_FUNCTION_REGION');
const fromEmail = defineString('TRUSTPILOT_FROM_EMAIL');
const startAt = defineString('TRUSTPILOT_START_AT', { default: 'disabled' });
const afsAddress = defineSecret('TRUSTPILOT_AFS_ADDRESS');
const resendKey = defineSecret('TRUSTPILOT_RESEND_KEY');

export const queueTrustpilotReview = onDocumentWritten({
  document: 'bookings/{bookingDocumentId}',
  database,
  region,
  retry: true,
  secrets: [afsAddress, resendKey],
}, async (event) => {
  if (!event.data || startAt.value() === 'disabled') return;
  const { before, after } = event.data;
  const config = {
    startAt: startAt.value(),
    from: fromEmail.value(),
    to: afsAddress.value(),
  };
  const result = await handleBooking({
    previous: before.data(),
    booking: after.data(),
    occurredAt: after.updateTime?.toMillis(),
    bookingPath: after.ref.path,
    config,
    ledger: invitationLedger(getFirestore(app, event.database)),
    send: (message, referenceId) => sendAfsEmail(message, referenceId, resendKey.value()),
  });
  if (result?.issue) warn('Trustpilot invitation needs review', result);
});
