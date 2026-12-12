// FCM HTTP v1 data-only messages. Keep student details off the lock screen.
self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const message = event.data?.json()?.data;
    if (!message?.device || !message.occurrence) return;
    const cache = await caches.open('hearthaway-phone-alerts-v1');
    const consent = await (await cache.match('/phone-reminder-consent'))?.json();
    if (consent?.device !== message.device) return;
    await self.registration.showNotification('HearthAway', {
      body: 'A student follow-up is due. Open Sales to review it.',
      data: { student: message.student }, tag: message.occurrence, renotify: false, icon: '/pwa-icon/192',
    });
  })());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL('/sales', self.location.origin);
    const student = event.notification.data?.student;
    if (/^HA-\d{4}-\d{6}$/.test(student)) url.searchParams.set('followUp', student);
    const sales = url.href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url === sales);
    if (existing) return existing.focus();
    return self.clients.openWindow(sales);
  })());
});
