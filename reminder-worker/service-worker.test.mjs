import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

test('background push checks device consent, shows generic content and opens the same-origin lead', async () => {
  const handlers = {}, shown = [], opened = [];
  let consent = { device: 'phone' };
  const self = {
    addEventListener: (name, fn) => { handlers[name] = fn; }, location: { origin: 'https://example.invalid' },
    registration: { showNotification: async (...args) => shown.push(args) },
    clients: { matchAll: async () => [], openWindow: async url => opened.push(url) },
  };
  vm.runInNewContext(readFileSync(new URL('../public/phone-reminders-sw.js', import.meta.url), 'utf8'), {
    self, URL, caches: {open: async () => ({match: async () => ({json: async () => consent})})}
  });
  const message = {device:'phone',occurrence:'opaque-hash',student:'HA-2026-100100'};
  function fire(type, props) {
    let work;
    handlers[type]({...props, waitUntil: promise => {work = promise;}});
    return work;
  }
  const push = () => fire('push', {data:{json: () => ({data:message})}});
  await push();
  assert.equal(shown.length, 1);
  assert.equal(shown[0][1].tag, message.occurrence);
  assert.ok(!shown[0][1].body.includes(message.student));
  await fire('notificationclick', {notification:{close(){},data:shown[0][1].data}});
  assert.deepEqual(opened, ['https://example.invalid/sales?followUp=HA-2026-100100']);
  consent = undefined;
  await push();
  assert.equal(shown.length, 1);
});
