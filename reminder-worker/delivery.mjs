import { createHash, randomUUID } from 'node:crypto';
import { followUpTime } from '../lib/follow-up-time.ts';

export function occurrence(lead, device, now) {
  if (!lead || !device || !device.uid || (lead.leadOwnerId ?? lead.assignedSalesExecutiveId) !== device.uid ||
      lead.isTestRecord || ['Archived', 'Flagged For Archival'].includes(lead.archivalStatus)) return;
  const closed = lead.pipelineStage ? ['Closed Won', 'Cancelled', 'Disqualified'].includes(lead.pipelineStage) :
    lead.leadStatus === 'Lost' || ['Cancelled', 'Moved In'].includes(lead.moveInStatus) ||
    ['Cancelled', 'Move-in Confirmed', 'Booked'].includes(lead.bookingStatus);
  const due = followUpTime(lead);
  if (closed || !Number.isFinite(due) || due > now || due < device.enabledAt.toMillis()) return;
  return due;
}

export function canReceive(user, profile, assignment) {
  const claims = user.customClaims || {};
  const legacy = { management: 'admin', sales: 'management', portfolio_owner: 'management' };
  const role = assignment?.role || claims.internalRole || legacy[claims.leadOperationsRole];
  return !user.disabled && !claims.intakeLookup && profile && (profile.status ?? 'approved') === 'approved' &&
    (profile.isApproved ?? true) === true && profile.deletedAt == null && ['admin', 'management'].includes(role);
}

export function occurrenceId(lead, device, due) {
  return createHash('sha256').update(JSON.stringify([lead, device, due])).digest('hex');
}

export function canClaim(receipt, now) {
  return !receipt || (!receipt.sent && receipt.retryAfter <= now);
}

export async function deliver({ db, auth, send }, leadId, deviceId, device, due, id) {
  const claim = randomUUID();
  const deviceRef = db.collection('phoneReminderDevices').doc(deviceId);
  const ref = db.collection('phoneReminderReceipts').doc(id);
  const account = await auth.getUser(device.uid).catch(error => {
    if (error.code !== 'auth/user-not-found') throw error;
    return null;
  });
  if (!account) return false;
  const target = await db.runTransaction(async transaction => {
    const [current, phone, prior, profile, role] = await transaction.getAll(
      db.collection('students').doc(leadId), deviceRef, ref,
      db.collection('users').doc(device.uid), db.collection('roleAssignments').doc(device.uid));
    const now = Date.now();
    if (prior.data()?.sent) return 'sent';
    if (phone.data()?.uid !== device.uid || occurrence(current.data(), phone.data(), now) !== due ||
        !canReceive(account, profile.data(), role.data()) || !canClaim(prior.data(), now)) return;
    transaction.set(ref, { claim, retryAfter: now + 120_000, sent: false });
    return { token: phone.data().token, student: current.data().studentId };
  });
  if (target === 'sent') return true;
  if (!target) return false;
  const { token, student } = target;
  try {
    await send({ token, data: { device: deviceId, occurrence: id, student },
      webpush: { headers: { TTL: '300', Urgency: 'high', Topic: id.slice(0, 32) } } });
  } catch (error) {
    if (error.code !== 'messaging/registration-token-not-registered' &&
        error.code !== 'messaging/invalid-registration-token') throw error;
    await db.runTransaction(async tx => {
      if ((await tx.get(deviceRef)).data()?.token === token) tx.delete(deviceRef);
    });
    return false;
  }
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.claim === claim) tx.set(ref, { sent: true });
  });
  return true;
}
