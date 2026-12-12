// Staging only. No mail service, triggers, drafts, or delivery receipts.
const root = 'https://firestore.googleapis.com/v1/projects/hearthaway-staging/databases/(default)/documents';
const sales = 'https://erp-hearthaway-git-codex-follow-up-phone-reminders-boku-wa-tobi.vercel.app/sales';
const windowMs = 5 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

function previewNotifications() {
  const now = Date.now();
  const leads = readRows_('students', [
    'studentId', 'leadOwnerId', 'assignedSalesExecutiveId', 'salesOwnerId', 'pipelineStage',
    'archivalStatus', 'leadStatus', 'bookingStatus', 'moveInStatus', 'createdAt',
    'nextFollowUpAt', 'isTestRecord', 'leadOwnerName', 'salesOwnerName'
  ]);
  const activities = readRows_('activities', [
    'studentId', 'activityType', 'performedBy', 'assignedToUid', 'newValue', 'leadDocumentId'
  ], 'act-' + (now - dayMs) + '-');
  const profiles = readRows_('users', ['role','status','isApproved','deletedAt']);
  const roles = new Map(readRows_('roleAssignments', ['role']).map(r => [r.docId, r.role]));
  const owners = new Set(profiles.filter(p => !p.deletedAt && p.isApproved !== false &&
    (p.status || 'approved') === 'approved' && ['management','admin'].includes(roles.get(p.docId) || p.role))
    .map(p => p.docId));
  const result = plan_(leads, activities, owners, now);
  console.log(JSON.stringify({
    mode: 'Preview only', leads: leads.length, eligibleOwners: owners.size,
    ready: result.ready.map(b => b.subject), waiting: result.waiting.length,
    briefingSubjects: result.briefings.map(b => b.subject)
  }));
  return result;
}

// One structured query per collection. Fail closed if the staging dataset outgrows this preview.
function readRows_(collectionId, names, startId) {
  const query = {
    from: [{collectionId}],
    select: {fields: names.map(fieldPath => ({fieldPath}))},
    limit: 1001
  };
  if (startId) {
    const path = root.slice(root.indexOf('projects/')) + '/' + collectionId + '/';
    query.orderBy = [{field: {fieldPath:'__name__'}, direction:'ASCENDING'}];
    query.startAt = {values:[{referenceValue:path + startId}], before:true};
    query.endAt = {values:[{referenceValue:path + 'act-:'}], before:true};
  }
  const response = UrlFetchApp.fetch(root + ':runQuery', {
    method:'post', contentType:'application/json', followRedirects:false, muteHttpExceptions:true,
    headers: {Authorization:'Bearer ' + ScriptApp.getOAuthToken()},
    payload:JSON.stringify({structuredQuery:query})
  });
  if (response.getResponseCode() !== 200) {
    throw Error(collectionId + ' read failed, HTTP ' + response.getResponseCode());
  }
  const docs = JSON.parse(response.getContentText()).filter(row => row.document);
  if (docs.length > 1000) throw Error('Preview capacity exceeded for ' + collectionId);
  return docs.map(({document}) => {
    const row = {docId:document.name.split('/').pop(), created:Date.parse(document.createTime)};
    for (const [name, value] of Object.entries(document.fields || {})) {
      if (name === 'performedBy') row.actor = value.mapValue?.fields?.userId?.stringValue;
      else row[name] = Object.values(value)[0];
    }
    return row;
  });
}

function activeLead_(lead) {
  if (lead.isTestRecord || ['Archived','Flagged For Archival'].includes(lead.archivalStatus)) return false;
  if (lead.pipelineStage) return !['Closed Won','Cancelled','Disqualified'].includes(lead.pipelineStage);
  return lead.leadStatus !== 'Lost' && !['Cancelled','Moved In'].includes(lead.moveInStatus)
    && !['Cancelled','Move-in Confirmed','Booked'].includes(lead.bookingStatus);
}

function plan_(leads, activities, owners, now) {
  const latest = new Map();
  const byOwner = new Map();
  const daily = new Map();
  const result = {ready:[], waiting:[], briefings:[]};
  for (const event of activities) {
    if (!['Lead Owner Changed','Sales Owner Changed'].includes(event.activityType)) continue;
    if (!(event.created > now - dayMs && event.created <= now)) continue;
    const key = event.studentId + '/' + event.activityType;
    const prior = latest.get(key);
    if (!prior || event.created > prior.created) latest.set(key, {...event});
    else if (event.created === prior.created && event.docId !== prior.docId) prior.ambiguous = true;
  }
  function add(uid, id, kind, time, key) {
    if (!owners.has(uid)) return;
    if (!daily.has(uid)) daily.set(uid, {assigned:new Set(), overdue:new Set()});
    daily.get(uid)[kind === 'followUp' ? 'overdue' : 'assigned'].add(id);
    if (time <= now - dayMs) return;
    if (!byOwner.has(uid)) byOwner.set(uid, []);
    byOwner.get(uid).push({id,kind,time,key});
  }
  const unique = new Map();
  for (const lead of leads) unique.set(lead.studentId, unique.has(lead.studentId) ? null : lead);
  for (const [id, lead] of unique) {
    if (!lead || !/^HA-\d{4}-\d{6}$/.test(id) || !activeLead_(lead)) continue;
    const owner = lead.leadOwnerId ?? lead.assignedSalesExecutiveId;
    for (const [kind, uid, name, label] of [
      ['lead', owner, lead.leadOwnerName, 'Lead Owner Changed'],
      ['sales', lead.salesOwnerId, lead.salesOwnerName, 'Sales Owner Changed']
    ]) {
      const event = latest.get(id + '/' + label);
      if (!uid || !event || event.ambiguous || !event.actor || event.actor === uid) continue;
      if (event.leadDocumentId && event.leadDocumentId !== lead.docId) continue;
      if (event.assignedToUid !== undefined ? event.assignedToUid !== uid : !name || event.newValue !== name) continue;
      add(uid, id, kind, event.created, event.docId);
    }
    const due = followUpTime(lead);
    if (due <= now) add(owner, id, 'followUp', due, id + '/' + owner + '/' + due);
  }
  for (const [uid, events] of byOwner) {
    events.sort((a,b) => a.time - b.time || a.key.localeCompare(b.key));
    let batch = [];
    for (const event of events) {
      if (batch.length && event.time >= batch[0].time + windowMs) {
        result.ready.push(summary_(uid, batch));
        batch = [];
      }
      batch.push(event);
    }
    const target = now >= batch[0].time + windowMs ? result.ready : result.waiting;
    target.push(summary_(uid, batch));
  }
  for (const [uid, counts] of daily) {
    result.briefings.push({uid, subject:'Your day at HearthAway', url:sales,
      body:counts.assigned.size + ' assigned in the last 24 hours, ' + counts.overdue.size + ' follow-ups due.'});
  }
  return result;
}

function summary_(uid, events) {
  const assigned = new Set();
  const followUps = new Set();
  const roles = new Map();
  for (const item of events) {
    (item.kind === 'followUp' ? followUps : assigned).add(item.id);
    if (!roles.has(item.id)) roles.set(item.id, new Set());
    roles.get(item.id).add(item.kind);
  }
  const parts = [];
  if (assigned.size) parts.push(assigned.size + (assigned.size === 1 ? ' new lead assigned' : ' new leads assigned'));
  if (followUps.size) parts.push(followUps.size + (followUps.size === 1 ? ' follow-up due' : ' follow-ups due'));
  const labels = {lead:'Lead owner', sales:'Sales owner', followUp:'Follow-up due'};
  const items = Array.from(roles, ([id, kinds]) => ({
    id, reasons:Array.from(kinds, kind => labels[kind]),
    url:kinds.size === 1 && kinds.has('sales') ? sales : sales + '?followUp=' + id
  }));
  return {uid, subject:parts.join(' · '), items, keys:events.map(e => e.key), readyAt:events[0].time + windowMs};
}

// Old date-only entries use the team's India calendar. Timestamp entries must identify an instant.
function timestamp(value) {
  const parts = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value);
  if (!parts) return NaN;
  const calendarDay = new Date(parts[1] + 'T00:00:00Z');
  if (!Number.isFinite(calendarDay.getTime()) || !calendarDay.toISOString().startsWith(parts[1])) return NaN;
  return Date.parse(value.length === 10 ? value + 'T00:00:00+05:30' : value);
}

function followUpTime(lead) {
  const value = lead.nextFollowUpAt?.trim() || '';
  return value === 'Within 2 hours' ? timestamp(lead.createdAt || '') + 7200000 : timestamp(value);
}

function testBatching() {
  const now = Date.now();
  const users = new Set(['a','b']);
  const leads = [];
  const events = [];
  for (let i = 0; i < 25; i++) {
    const studentId = 'HA-2026-' + (100000 + i);
    const leadOwnerId = i < 15 ? 'a' : 'b';
    leads.push({studentId, leadOwnerId});
    events.push({studentId, assignedToUid:leadOwnerId, actor:'manager', docId:'event' + i,
      created:now - 600000 + i * 1000, activityType:'Lead Owner Changed'});
  }
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const result = plan_(leads, events, users, now);
  check(result.ready.length === 2 && result.ready[0].items.length === 15 &&
    result.ready[1].items.length === 10, 'Recipient batching');
  check(result.briefings.length === 2, 'Daily summary');
  const one = leads[0], event = events[0];
  const preview = (changes, history) => plan_([{...one,...changes}], history, users, now);
  check(preview({}, [event,event]).ready[0].items.length === 1, 'Duplicate event');
  check(!preview({}, [{...event,actor:'a'}]).ready.length, 'Self assignment');
  check(!preview({leadOwnerId:'b'}, [event]).ready.length, 'Reassigned');
  check(!preview({archivalStatus:'Archived'}, [event]).ready.length, 'Archived');
  check(!preview({nextFollowUpAt:''}, []).ready.length, 'Completed');
  check(!preview({nextFollowUpAt:new Date(now + 1).toISOString()}, []).ready.length, 'Rescheduled');
  check(preview({}, [{...event,created:now - windowMs + 1}]).waiting.length === 1, 'Open window');
  check(preview({}, [{...event,created:now - windowMs}]).ready.length === 1, 'Closed window');
  const salesEvent = {...event,activityType:'Sales Owner Changed',docId:'sales',assignedToUid:'b'};
  check(preview({salesOwnerId:'b'}, [event,salesEvent]).ready.length === 2, 'Separate roles');
  const both = preview({salesOwnerId:'a'}, [event,{...salesEvent,assignedToUid:'a'}]);
  check(both.ready[0].items.length === 1 && both.ready[0].items[0].reasons.length === 2, 'Combined roles');
  check(!plan_(leads,events,new Set(),now).ready.length, 'Disabled owners');
  console.log('13 checks passed. 25 assignments produced two summaries of 15 and 10.');
}
