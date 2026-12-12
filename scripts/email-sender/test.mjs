// Run from the repository root with node scripts/email-sender/test.mjs
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const now=Date.now(), state={}, sent=[];
const lead={docId:'abc',studentId:'HA-2026-111111',leadOwnerId:'a'};
const assignment={docId:'act-123',studentId:lead.studentId,leadDocumentId:'abc',actor:'b',created:now-600000,assignedToUid:'a',activityType:'Lead Owner Changed'};
const context=vm.createContext({
  console,LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
  PropertiesService:{getScriptProperties:()=>({getProperties:()=>({...state}),setProperties:x=>Object.assign(state,x),setProperty:(k,v)=>state[k]=v,deleteProperty:k=>delete state[k]})},
  MailApp:{getRemainingDailyQuota:()=>100,sendEmail:m=>sent.push(m)},
  Utilities:{formatDate:(_t,_tz,fmt)=>fmt==='HH'?'10':'20261212'}
});
vm.runInContext(readFileSync(new URL('Code.gs',import.meta.url),'utf8'),context);
context.testBatching();
context.recent_=()=>({leads:[lead],events:[assignment]});
context.staff_=()=>new Map([['a','a@example.test']]);
context.runReminders();
assert.equal(sent.length,0);
state.start=String(now-1000000);
context.runReminders();
context.runReminders();
assert.equal(sent.length,1);
assert.equal(sent[0].name,'Madara Uchiha');
assert.equal(sent[0].to,'a@example.test');
assert.match(sent[0].body,/sales\?followUp=HA-2026-111111/);
lead.nextFollowUpAt=new Date(now-400000).toISOString();
context.runReminders();
context.runReminders();
assert.equal(sent.length,2);
assert.equal(sent[1].subject,'1 follow-up due');
context.Utilities.formatDate=(_t,_tz,fmt)=>fmt==='HH'?'09':'20261213';
context.readRows_=()=>[lead];
context.runReminders();
context.runReminders();
assert.equal(sent.length,3);
assert.equal(sent[2].subject,'Your day in Shinrabansho');
console.log('Mock sender passed activation, repeat delivery, scheduled and morning checks.');
const guard=vm.createContext({console});
vm.runInContext(readFileSync(new URL('Code.gs',import.meta.url),'utf8'),guard);
const users=['staff','linked','alias','conflict','other','partner','shared'].map(docId=>({docId,email:docId+'@internal.test',role:'management'}));
users[2].email='P.art+reminders@gmail.com';
users[3].role='partner';
users[4].partnerId='PART-1';
users[5].role='partner';
users[6].email=users[5].email;
const data={leadOwnerDirectory:users, users,roleAssignments:[{docId:'conflict',role:'admin'}],partners:[{accountUid:'linked',email:'part@googlemail.com'}]};
guard.readRows_=name=>data[name];
assert.deepEqual([...guard.staff_().keys()],['staff','linked','other']);
data.partners.push({accountUid:'other',email:users[4].email});
assert.equal(guard.staff_().has('other'),true);
data.roleAssignments.push({docId:'other',role:'partner'});
assert.equal(guard.staff_().has('other'),false);
data.partners.push({accountUid:'different',email:users[1].email});
assert.equal(guard.staff_().has('linked'),false);
data.partners=[];
assert.throws(()=>guard.staff_(),/Cannot verify/);
console.log('Partner exclusions and missing-directory stop passed.');
