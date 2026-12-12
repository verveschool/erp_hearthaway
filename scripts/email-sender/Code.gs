const root = 'https://firestore.googleapis.com/v1/projects/astral-thunder-kf6jr/databases/ai-studio-7b4966a7-1d3f-4ab2-bcc5-924d7c1e1515/documents';
const sales = 'https://app.hearthaway.com/sales';
const windowMs = 300000, dayMs = 86400000;
const fields = ['studentId','leadOwnerId','assignedSalesExecutiveId','salesOwnerId','pipelineStage','archivalStatus','leadStatus','bookingStatus','moveInStatus','createdAt','nextFollowUpAt','isTestRecord'];
function checkProduction() {
  const owners = staff_();
  const leads = readRows_('students',fields);
  const sample = recent_(Date.now());
  console.log(JSON.stringify({eligible:owners.size, leads:leads.length, recent:sample.leads.length, quota:MailApp.getRemainingDailyQuota(), triggers:ScriptApp.getProjectTriggers().length, enabled:!!PropertiesService.getScriptProperties().getProperty('start')}));
  if (!owners.size) throw Error('No eligible staff');
}
function staff_(){
  const directory = new Set(readRows_('leadOwnerDirectory',['displayName']).filter(x=>!/^QA\b|\btest\b/i.test(x.displayName)).map(x=>x.docId));
  const profiles = readRows_('users',['role','status','isApproved','deletedAt','email']);
  const roles = new Map(readRows_('roleAssignments',['role']).map(p=>[p.docId,p.role]));
  // Missing partner data must abort the run.
  const partners = readRows_('partners',['accountUid','email']);
  if (!partners.length) throw Error('Cannot verify partner exclusions');
  const mailbox = value => {
    const address = String(value || '').trim().toLowerCase().replace(/@googlemail[.]com$/, '@gmail.com');
    const parts = address.split('@');
    if (parts.length !== 2) return '';
    const local = parts[0].split('+')[0];
    return (parts[1]==='gmail.com' ? local.replace(/[.]/g,'') : local) + '@' + parts[1];
  };
  // A role change can leave the same UID and email on an old partner record.
  // Only exempt that specific pair if both sources now identify internal staff.
  const internal = p => ['admin','management'].includes(p.role) &&
    ['admin','management'].includes(roles.has(p.docId) ? roles.get(p.docId) : p.role);
  const current = new Map(profiles.filter(internal).map(p=>[p.docId,mailbox(p.email)]));
  const denied = new Set();
  for(const partner of partners){
    const address=mailbox(partner.email);
    if(!partner.accountUid || current.get(partner.accountUid)!==address) denied.add(address);
  }
  for(const p of profiles){
    if (!internal(p)) denied.add(mailbox(p.email));
  }
  const staff = new Map(), seen = new Set();
  for(const p of profiles){
    if(!directory.has(p.docId) || p.deletedAt || p.isApproved===false || (p.status||'approved')!=='approved' || !['management','admin'].includes(roles.get(p.docId)||p.role)) continue;
    const email = String(p.email||'').trim().toLowerCase();
    if(!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || /^(qa[.+_-]|test[.+_-])|@example\.|\.invalid$/.test(email)) continue;
    if(!internal(p) || denied.has(mailbox(email))) continue;
    if(seen.has(email)) throw Error('Duplicate staff address');
    seen.add(email); staff.set(p.docId,email);
  }
  return staff;
}
function readRows_(collectionId, names, startId, where) {
  const query = {
    from: [{collectionId}],
    select: {fields: names.map(fieldPath => ({fieldPath}))},
    limit: 1001
  };
  if(where) query.where = where;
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
  if (docs.length > 1000) throw Error('Query capacity exceeded for ' + collectionId);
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

function plan_(leads, activities, owners, now, start, claimed) {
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
    if (time < start || time <= now - 3600000 || claimed[key]) return;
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
      if (!event.assignedToUid || event.leadDocumentId !== lead.docId) continue;
      if (event.assignedToUid !== uid) continue;
      add(uid, id, kind, event.created, event.docId);
    }
    const due = followUpTime(lead);
    if (due <= now) add(owner, id, 'followUp', due, lead.docId + '/' + owner + '/' + due);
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
    if(counts.overdue.size) result.briefings.push({uid, subject:'Your day in Shinrabansho', url:sales,
      body:counts.overdue.size + ' overdue. Open My follow-ups in Sales to review your queue.'});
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


function recent_(now) {
  const since = now - 3600000;
  const events = readRows_('activities',['studentId','activityType','performedBy','assignedToUid','leadDocumentId'],'act-' + (since-7200000) + '-');
  const ids = new Set(events.filter(e=>e.activityType==='Lead Submitted' ? e.created <= now-7200000 && e.created>=since-7200000 : e.created>=since && e.assignedToUid).map(e=>e.leadDocumentId).filter(id=>/^[a-zA-Z0-9_-]{1,100}$/.test(id)));
  const range = (op,s)=>({fieldFilter:{field:{fieldPath:'nextFollowUpAt'},op,value:{stringValue:s}}});
  const iso = t=>new Date(t).toISOString();
  const leads = readRows_('students',fields,null,{compositeFilter:{op:'AND', filters:[range('GREATER_THAN_OR_EQUAL',iso(since)),range('LESS_THAN_OR_EQUAL',iso(now))]}});
  // A date without a time falls due at midnight IST.
  const today = iso(now+19800000).slice(0,10);
  if(timestamp(today)>=since) leads.push(...readRows_('students',fields,null,range('EQUAL',today)));
  const rows = new Map(leads.map(l=>[l.docId,l]));
  const keys = [...ids];
  while(keys.length){
    const values = keys.splice(0,25).map(id=>({referenceValue:root.slice(root.indexOf('projects/'))+'/students/'+id}));
    for(const row of readRows_('students',fields,null,{fieldFilter:{field:{fieldPath:'__name__'},op:'IN',value:{arrayValue:{values}}}})) rows.set(row.docId,row);
  }
  return {leads:[...rows.values()], events};
}
const quotes = ['This is not power of your creation!', 'I, Madara, declare you the strongest!', 'Wake up to reality!', "It’s time you woke up.", 'Hashirama, where did I go wrong?'];
function render_(b, i){
  const lines = b.items ? b.items.slice(0,25).map(item=>item.id+' · '+item.reasons.join(', ')+'\n'+item.url) : [b.body];
  if(b.items && b.items.length>25) lines.push('See all '+b.items.length+' leads in Sales.');
  return [b.subject, ...lines,'Open Sales · '+sales,'“'+quotes[i%quotes.length]+'”\nMadara Uchiha · Shinrabansho'].join('\n\n');
}
function runReminders(){
  const lock = LockService.getScriptLock();
  if(!lock.tryLock(1000)) return;
  try{
    const db = PropertiesService.getScriptProperties(), state = db.getProperties(), now = Date.now();
    const start = Number(state.start);
    if(!start || start>now) return;
    const day = Utilities.formatDate(new Date(now),'Asia/Kolkata','yyyyMMdd');
    const morning = Utilities.formatDate(new Date(now),'Asia/Kolkata','HH')==='09' && state.morning!==day;
    const {leads, events} = recent_(now);
    if(!morning && !leads.length) return;
    const all = morning ? readRows_('students',fields) : leads;
    const owners = staff_();
    const plan = plan_(all,events,owners,now,start,state);
    const batches = plan.ready.sort((a,b)=>Number(b.subject.includes('assigned'))-Number(a.subject.includes('assigned')));
    if(morning) for(const b of plan.briefings){
      if (batches.some(item=>item.uid===b.uid)) continue;
      const key = 'daily/'+day+'/'+b.uid;
      if(!state[key]) batches.push({...b,keys:[key]});
    }
    for(const [key,v] of Object.entries(state)) if(/^(daily\/|act-)|\//.test(key) && Number(v)<now-2*dayMs) db.deleteProperty(key);
    let remaining = Math.min(100-Number(state['count'+day]||0),MailApp.getRemainingDailyQuota());
    for(const b of batches){
      if(remaining<=0) {console.warn('Daily recipient limit');return;}
      const i = Number(state['quote'+b.uid]||0);
      const body = render_(b,i);
      const recipient = staff_().get(b.uid);
      if (!recipient || recipient !== owners.get(b.uid)) throw Error('Recipient no longer eligible');
      const updates = {['quote'+b.uid]:String(i+1), ['count'+day]:String(Number(state['count'+day]||0)+1)};
      for(const key of b.keys) updates[key]=String(now);
      db.setProperties(updates);
      Object.assign(state,updates);
      MailApp.sendEmail({to:recipient,name:'Madara Uchiha',replyTo:'duggal@hearthaway.com',subject:b.subject,body});
      remaining--;
    }
    if(morning) db.setProperty('morning',day);
  } finally {lock.releaseLock();}
}
function activate(){
  checkProduction();
  const db = PropertiesService.getScriptProperties();
  if(db.getProperty('start') || ScriptApp.getProjectTriggers().length) throw Error('Already configured');
  db.setProperty('start',String(Date.now()));
  ScriptApp.newTrigger('runReminders').timeBased().everyMinutes(5).create();
}
function pause(){
  PropertiesService.getScriptProperties().deleteProperty('start');
  for(const t of ScriptApp.getProjectTriggers()) if(t.getHandlerFunction()==='runReminders') ScriptApp.deleteTrigger(t);
}
function testBatching() {
  const now = Date.now();
  const users = new Set(['a','b']);
  const leads = [];
  const events = [];
  for (let i = 0; i < 25; i++) {
    const studentId = 'HA-2026-' + (100000 + i);
    const leadOwnerId = i < 15 ? 'a' : 'b';
    leads.push({studentId,leadOwnerId,docId:studentId});
    events.push({studentId, leadDocumentId:studentId,assignedToUid:leadOwnerId, actor:'manager', docId:'event' + i,
      created:now - 600000 + i * 1000, activityType:'Lead Owner Changed'});
  }
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const result = plan_(leads, events, users, now,now-dayMs,{});
  check(result.ready.length === 2 && result.ready[0].items.length === 15 &&
    result.ready[1].items.length === 10, 'Recipient batching');
  check(result.briefings.length === 0, 'Daily summary');
  const one = leads[0], event = events[0];
  const preview = (changes, history) => plan_([{...one,...changes}], history, users, now,now-dayMs,{});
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
  check(!plan_(leads,events,new Set(),now,now-dayMs,{}).ready.length, 'Disabled owners');
  check(!plan_(leads,events,users,now,now-1000,{}).ready.length,'Activation gate');
  check(!plan_([one],[event],users,now,now-dayMs,{event0:1}).ready.length,'Persistent claim');
  const due = preview({nextFollowUpAt:new Date(now-600000).toISOString()},[]);
  check(due.ready.length===1 && due.briefings.length===1,'Overdue');
  check(!preview({isTestRecord:true},[event]).ready.length,'Test data');
  check(render_(due.ready[0],0)!==render_(due.ready[0],1),'Quote rotation');
  console.log('18 checks passed. 25 assignments produced two summaries of 15 and 10.');
}
