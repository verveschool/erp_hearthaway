import assert from 'node:assert/strict';
import test from 'node:test';
import { checkScheduleEdit, dueFollowUps, followUpTime } from '../lib/follow-up-reminders';

const start = '2026-12-04T08:00:00Z';
const lead = {
  fullName: 'QA Student', studentId: 'QA-1', createdAt: start, nextFollowUpAt: 'Within 2 hours',
  leadOwnerId: 'owner', pipelineStage: 'Active' as const,
};
const now = Date.parse('2026-12-04T10:00:00Z');

test('legacy two-hour deadline fires at the boundary and stays overdue across sessions', () => {
  assert.equal(dueFollowUps([lead], 'owner', now - 1).length, 0);
  for (const clock of [now, now + 86400000]) {
    assert.equal(dueFollowUps([lead, lead], 'owner', clock).length, 1);
  }
});

test('date-only values use India midnight and explicit offsets identify the same instant everywhere', () => {
  const time = (nextFollowUpAt: string) => followUpTime({ ...lead, nextFollowUpAt });
  assert.equal(time('2026-12-05'), Date.parse('2026-12-04T18:30:00Z'));
  assert.equal(time('2026-12-04T15:30:00+05:30'), now);
  for (const value of ['', 'Call Friday', '2026-02-30', '2026-12-04T15:30', '2026-12-04T25:00Z']) {
    assert.ok(Number.isNaN(time(value)));
  }
});

test('only the lead owner gets a reminder, including legacy assignments', () => {
  const assigned = { ...lead, assignedSalesExecutiveId: 'previous', salesOwnerId: 'sales' };
  for (const uid of ['previous', 'sales', '', 'admin']) assert.deepEqual(dueFollowUps([assigned], uid, now), []);
  assert.equal(dueFollowUps([{ ...assigned, leadOwnerId: undefined }], 'previous', now).length, 1);
  assert.equal(dueFollowUps([{ ...assigned, leadOwnerId: '' }], 'previous', now).length, 0);
});

test('completion, rescheduling and terminal stages remove old reminders on the next snapshot', () => {
  for (const pipelineStage of ['Closed Won', 'Disqualified', 'Cancelled'] as const) {
    assert.deepEqual(dueFollowUps([{ ...lead, pipelineStage }], 'owner', now), []);
  }
  assert.deepEqual(dueFollowUps([{ ...lead, archivalStatus: 'Archived' }], 'owner', now), []);
  assert.deepEqual(dueFollowUps([{ ...lead, nextFollowUpAt: '' }], 'owner', now), []);
  const later = { ...lead, nextFollowUpAt: '2026-12-05T10:00:00Z', followUpStage: 'Follow-up 3' as const };
  assert.deepEqual(dueFollowUps([later], 'owner', now), []);
  assert.deepEqual(dueFollowUps([later, { ...lead, studentId: 'QA-2' }], 'owner', now + 86400000)
    .map(row => row.lead.studentId), ['QA-2', 'QA-1']);
});

test('a stale form cannot complete or replace a newer schedule, retries and unrelated edits are safe', () => {
  assert.throws(() => checkScheduleEdit('newer', 'original', ''));
  assert.throws(() => checkScheduleEdit('newer', 'original', 'different'));
  checkScheduleEdit('newer', 'original', undefined);
  checkScheduleEdit('newer', 'original', 'newer');
  checkScheduleEdit('original', 'original', '');
});
