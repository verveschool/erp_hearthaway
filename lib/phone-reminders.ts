import { beforeAuthStateChanged } from 'firebase/auth';
import { deleteDoc, doc, getDocFromServer, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';

const consentCache = 'hearthaway-phone-alerts-v1';
const consentKey = '/phone-reminder-consent';
const vapidKey = process.env.NEXT_PUBLIC_REMINDER_VAPID_KEY;
export const phoneAlertsConfigured = Boolean(vapidKey);

export async function phoneConsent(): Promise<{ uid: string; device: string } | undefined> {
  const cache = await caches.open(consentCache);
  return (await cache.match(consentKey))?.json();
}

export async function disablePhoneAlerts() {
  const consent = await phoneConsent();
  await caches.delete(consentCache);
  if (consent && auth.currentUser?.uid === consent.uid) {
    await deleteDoc(doc(db, 'phoneReminderDevices', consent.device));
  }
}

if (typeof window !== 'undefined' && phoneAlertsConfigured && 'caches' in window) {
  beforeAuthStateChanged(auth, async user => {
    const consent = await phoneConsent().catch(() => undefined);
    if (consent && consent.uid !== user?.uid) {
      // The worker stops showing notifications immediately, even during offline logout.
      await caches.delete(consentCache);
      if (auth.currentUser?.uid === consent.uid) {
        void deleteDoc(doc(db, 'phoneReminderDevices', consent.device)).catch(() => {});
      }
    }
  });
}

export async function registerPhone(uid: string, refresh = false) {
  if (!vapidKey || auth.currentUser?.uid !== uid || Notification.permission !== 'granted') return false;
  const { getMessaging, getToken, isSupported } = await import('firebase/messaging');
  if (!(await isSupported())) throw new Error('This browser does not support phone alerts.');
  const previous = await phoneConsent();
  if (refresh && previous?.uid !== uid) return false;
  await navigator.serviceWorker.register('/phone-reminders-sw.js');
  const registration = await navigator.serviceWorker.ready;
  const token = await getToken(getMessaging(auth.app), { vapidKey, serviceWorkerRegistration: registration });
  const device = previous?.uid === uid ? previous.device :
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(uid + ':' + token))),
      n => n.toString(16).padStart(2, '0')).join('');
  const reference = doc(db, 'phoneReminderDevices', device);
  if (auth.currentUser?.uid !== uid) return false;
  // Rules allow only the owner's existing document to be read. New IDs are never probed.
  const existing = previous?.uid === uid ? await getDocFromServer(reference) : null;
  if (existing?.exists()) {
    if (existing.data().token !== token) await updateDoc(reference, { token });
  } else {
    await setDoc(reference, { uid, token, enabledAt: serverTimestamp() });
  }
  if (auth.currentUser?.uid !== uid || (refresh && (await phoneConsent())?.device !== device)) return false;
  const cache = await caches.open(consentCache);
  await cache.put(consentKey, new Response(JSON.stringify({ uid, device })));
  return true;
}
