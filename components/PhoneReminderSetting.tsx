'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { disablePhoneAlerts, phoneAlertsConfigured, phoneConsent, registerPhone } from '@/lib/phone-reminders';

const subscribe = () => () => {};
const phoneSupport = () => window.isSecureContext && 'Notification' in window && 'PushManager' in window &&
  'serviceWorker' in navigator && 'caches' in window;

export function PhoneReminderSetting({ uid }: { uid: string }) {
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const available = useSyncExternalStore(subscribe, phoneSupport, () => null);
  useEffect(() => {
    if (!phoneAlertsConfigured || !available) return;
    let active = true;
    void phoneConsent().then(async consent => {
      if (!active || consent?.uid !== uid) return;
      if (Notification.permission !== 'granted') return disablePhoneAlerts();
      if (active) setEnabled(true);
      await registerPhone(uid, true);
    }).catch(() => { if (active) setMessage('Could not verify phone alerts. Check your connection and try again.'); });
    return () => { active = false; };
  }, [uid, available]);
  if (!phoneAlertsConfigured) return null;
  async function toggle() {
    setBusy(true);
    setMessage('');
    try {
      if (enabled) {
        await disablePhoneAlerts();
        setEnabled(false);
      } else {
        // iOS requires the permission request to start in this click handler.
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          setMessage('To receive alerts, allow notifications for this app in your device or browser settings.');
        } else {
          setEnabled(await registerPhone(uid));
        }
      }
    } catch {
      setMessage('Could not update phone alerts. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="text-sm">
    {available === false && <p>On iPhone, add the CRM to your Home Screen and open it there to enable alerts (iOS 16.4 or later).</p>}
    {available && <button className="ha-secondary-action" type="button" disabled={busy} onClick={toggle}>
      {enabled ? 'Turn off phone alerts' : 'Enable phone alerts'}
    </button>}
    {message && <p role="status">{message}</p>}
  </div>;
}
