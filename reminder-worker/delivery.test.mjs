import test from 'node:test';
import assert from 'node:assert/strict';
import { occurrence, occurrenceId, canClaim, canReceive } from './delivery.mjs';

const due = Date.parse('2026-12-07T13:00Z');
const phone = { uid: 'owner', enabledAt: { toMillis: () => due - 60000 } };
const lead = { assignedSalesExecutiveId: 'owner', nextFollowUpAt: new Date(due).toISOString() };

test('send only current, owned, due occurrences after consent', () => {
  assert.equal(occurrence(lead, phone, due), due);
  assert.equal(occurrence(lead, phone, due - 1), undefined);
  for (const change of [{ leadOwnerId: 'new' }, { nextFollowUpAt: '' }, { pipelineStage: 'Closed Won' },
    { bookingStatus: 'Booked' }, { archivalStatus: 'Archived' }, { isTestRecord: true },
    { nextFollowUpAt: '2020-01-01' }]) assert.equal(occurrence({...lead, ...change}, phone, due), undefined);
});
test('active internal identity required and role assignments override claims', () => {
  const user = { customClaims: { leadOperationsRole: 'sales' } };
  assert.equal(canReceive(user, {}, null), true);
  for (const profile of [{ status: 'pending' }, { deletedAt: 'today' }, { isApproved: false }]) {
    assert.equal(canReceive(user, profile, null), false);
  }
  assert.equal(canReceive(user, {}, { role:'partner' }), false);
  assert.equal(canReceive({ ...user, disabled: true }, {}, null), false);
});
test('deduplicate per installation and deadline; retry expired leases', () => {
  assert.equal(occurrenceId('a','b',due), occurrenceId('a','b',due));
  assert.notEqual(occurrenceId('a','b',due), occurrenceId('a','c',due));
  assert.notEqual(occurrenceId('a','b',due), occurrenceId('a','b',due+1));
  assert.equal(canClaim({sent:true}, due), false);
  assert.equal(canClaim({sent:false,retryAfter:due+1}, due), false);
  assert.equal(canClaim({sent:false,retryAfter:due}, due), true);
});
