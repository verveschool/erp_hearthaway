import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, getDocsFromServer, query, where, connectFirestoreEmulator, doc, getDocFromServer, getFirestore, serverTimestamp, writeBatch, setDoc, terminate, updateDoc } from 'firebase/firestore';

// This suite targets only the disposable demo project and loopback emulators.
async function run() {
  const app = initializeApp({ projectId: 'demo-hearthaway-qa', apiKey: 'local-qa-only' });
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://127.0.0.1:49199', { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 48081);
  const login = async (alias: string) => (await signInWithEmailAndPassword(auth, `${alias}@example.invalid`, 'only-local-fixtures')).user;
  const denied = async (operation: Promise<unknown>) => assert.rejects(operation, (error: { code?: string }) => error.code === 'permission-denied');
  try {
    const student = (await createUserWithEmailAndPassword(auth, 'qa-public-student@example.invalid', 'only-local-fixtures')).user;
    const ownProfile = doc(db, 'users', student.uid);
    await denied(getDocsFromServer(collection(db, 'students')));
    await denied(getDocsFromServer(collection(db, 'properties')));
    await denied(getDocFromServer(doc(db, 'leadOperations', 'intake')));
    await denied(setDoc(ownProfile, { role: 'partner', status: 'approved', isApproved: true, partnerId: 'PART-U-' + student.uid }));
    await denied(setDoc(ownProfile, { role: 'admin', status: 'approved', isApproved: true }));
    await setDoc(ownProfile, { uid: student.uid, role: 'partner', status: 'pending', isApproved: false, partnerId: 'PART-U-' + student.uid });
    await denied(updateDoc(ownProfile, { status: 'approved', isApproved: true }));
    await denied(getDocsFromServer(collection(db, 'students')));
    await denied(setDoc(doc(db, 'properties', 'qa-public'), { name: 'Forbidden' }));
    await denied(setDoc(doc(db, 'leadOperations', 'intake'), { updatedAt: serverTimestamp() }));
    const admin = await login('qa-admin');
    const manager = await login('qa-management');
    const validOwner = await login('qa-sales');
    const disabledOwner = await login('qa-disabled');
    const missingDirectoryOwner = await login('qa-no-directory');
    const partner = await login('qa-partner');
    const device = doc(db, 'phoneReminderDevices', 'a'.repeat(64));
    const entry = { uid: partner.uid, token: 'fixture-token', enabledAt: serverTimestamp() };
    await denied(setDoc(device, entry));
    await login('qa-sales');
    await denied(setDoc(device, entry));
    await setDoc(device, { ...entry, uid: validOwner.uid });
    await updateDoc(device, { token: 'rotated' });
    await denied(updateDoc(device, { uid: manager.uid }));
    await denied(setDoc(doc(db, 'phoneReminderReceipts', 'test'), {sent:true}));
    await login('qa-management');
    await denied(getDocFromServer(device));
    await denied(updateDoc(device, { token: 'foreign' }));
    await denied(getDocsFromServer(collection(db, 'phoneReminderDevices')));
    await login('qa-partner');
    const lead = doc(db, 'students', 'qa-access-lead');
    await setDoc(lead, { studentId: 'HA-2026-100002', fullName: 'QA Intake', partnerId: 'PART-00001', intake: 'Sep-27', leadStatus: 'New', archivalStatus: 'Active' });
    assert.equal((await getDocFromServer(lead)).data()?.intake, 'Sep-27');
    await denied(updateDoc(lead, { leadOwnerId: validOwner.uid, assignedSalesExecutiveId: validOwner.uid }));
    await denied(getDocFromServer(doc(db, 'payments', 'private')));
    await denied(getDocFromServer(doc(db, 'activities', 'private')));
    await denied(getDocFromServer(doc(db, 'operationalActivities', 'private')));
    await denied(setDoc(doc(db, 'users', partner.uid), { role: 'admin' }, { merge: true }));

    await login('qa-partner-two');
    await denied(getDocFromServer(lead));
    await denied(updateDoc(lead, { intake: 'Sep-28' }));
    await denied(getDocsFromServer(collection(db, 'students')));
    const own = query(collection(db, 'students'), where('partnerId', '==', 'PART-00002'));
    assert.deepEqual((await getDocsFromServer(own)).docs.map(d => d.id), ['qa-other-lead']);
    await login('qa-finance');
    await getDocFromServer(doc(db, 'payments', 'private'));
    await login('qa-management');
    const note = doc(db, 'activities', 'qa-note');
    await setDoc(note, { activityType: 'Internal Note Added', description: 'Saved note', performedBy: { userId: manager.uid } });
    const notes = await getDocsFromServer(query(collection(db, 'activities'), where('activityType', '==', 'Internal Note Added')));
    assert.ok(notes.docs.some(entry => entry.id === note.id && entry.data().description === 'Saved note'));
    for (const pipelineStage of ['No Response', 'CAS/Visa Awaited', 'Deferred', 'Short Stay', 'Closed Won']) {
      await updateDoc(lead, { pipelineStage });
      assert.equal((await getDocFromServer(lead)).data()?.pipelineStage, pipelineStage);
    }
    await denied(updateDoc(lead, { pipelineStage: 'Unknown' }));
    await updateDoc(lead, { leadOwnerId: validOwner.uid, assignedSalesExecutiveId: validOwner.uid });
    await denied(updateDoc(lead, { leadOwnerId: disabledOwner.uid, assignedSalesExecutiveId: disabledOwner.uid }));
    await denied(updateDoc(lead, { leadOwnerId: missingDirectoryOwner.uid, assignedSalesExecutiveId: missingDirectoryOwner.uid }));
    await denied(updateDoc(lead, { leadOwnerId: validOwner.uid, assignedSalesExecutiveId: manager.uid }));
    await denied(getDocFromServer(doc(db, 'payments', 'private')));
    await denied(getDocFromServer(doc(db, 'activities', 'private')));
    const feed = doc(db, 'operationalActivities', 'qa-feed');
    const event = { id: feed.id, studentId: 'HA-2026-100002', timestamp: '24 Nov 2026, 00:00', performedBy: { userId: manager.uid, name: 'QA Management', role: 'management' }, activityType: 'Lead Submitted' };
    await setDoc(feed, event);
    assert.equal((await getDocFromServer(feed)).data()?.activityType, 'Lead Submitted');
    await denied(setDoc(doc(db, 'operationalActivities', 'qa-financial-leak'), { ...event, id: 'qa-financial-leak', description: 'private financial details' }));
    await denied(updateDoc(feed, { activityType: 'Lead Archived' }));
    await denied(setDoc(doc(db, 'operationalActivities', 'qa-spoof'), { ...event, id: 'qa-spoof', performedBy: { ...event.performedBy, userId: admin.uid } }));
    const lock = doc(db, 'leadOperations', 'intake');
    await setDoc(lock, { updatedAt: serverTimestamp() });
    await denied(setDoc(lock, { updatedAt: serverTimestamp(), extra: true }));
    await login('qa-admin');
    await getDocFromServer(doc(db, 'payments', 'private'));
    await getDocFromServer(doc(db, 'activities', 'private'));
    const roleAssignment = doc(db, 'roleAssignments', partner.uid);
    const profile = doc(db, 'users', partner.uid);
    const payment = doc(db, 'payments', 'private');
    const setAccountType = async (role: 'finance' | 'partner') => {
      const batch = writeBatch(db);
      batch.update(profile, { role });
      batch.set(roleAssignment, { role });
      await batch.commit();
    };
    await setAccountType('finance');
    await login('qa-partner');
    await getDocFromServer(payment);
    await login('qa-admin');
    await setAccountType('partner');
    await login('qa-partner');
    await denied(getDocFromServer(payment));
    assert.equal((await getDocFromServer(lead)).exists(), true);
    console.log('PASS: intake, role gates, owner eligibility, and operational activity restrictions.');
  } finally {
    await signOut(auth);
    await terminate(db);
    await deleteApp(app);
  }
}
void run().catch(error => { console.error(error); process.exitCode = 1; });
