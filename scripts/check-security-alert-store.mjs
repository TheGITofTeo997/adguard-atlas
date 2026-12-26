import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {SecurityAlertStore as Store,SECURITY_ALERT_LIMITS as L} from '../server/security-alert-store.js';import {normalizeVolumeRule} from '../server/security-volume.js';
import {StorageHealth} from '../server/storage-health.js';
const NOW=Date.UTC(2026,11,18,10),W=300000,rule=normalizeVolumeRule();
const signal=(i=0,fromMs=NOW-W)=>({instance:'fixture',scope:{kind:'client',id:'192.0.2.'+(i+1)},fromMs,toMs:fromMs+W,observed:400,expected:100,rule,ruleKey:JSON.stringify(rule),state:'anomalous',candidate:true,severity:'medium',source:'local-robust-ewma-volume',streak:2,baselineCoverage:{samples:32,distinctDays:8,firstMs:NOW-10*86400000,lastMs:NOW-W,completeTraffic:false}});
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-alert-store-')),file=path.join(dir,'alerts.sqlite'),stores=[];let at=NOW;const open=()=>{const s=new Store(file,'fixture',{now:()=>at});stores.push(s);return s;};t.after(()=>{for(const s of stores)s.close();fs.rmSync(dir,{recursive:true,force:true});});return {file,dir,store:open(),open,setNow:n=>at=n};}
test('real global quota blocks AlertStore creation and reopening before SQLite can modify files',t=>{
 const f=fixture(t),file=path.join(f.dir,'security-alerts.sqlite'),core=path.join(f.dir,'security-core.sqlite'),health=new StorageHealth(path.join(f.dir,'analytics.sqlite'),100,0);
 fs.writeFileSync(core,Buffer.alloc(96));assert.throws(()=>new Store(file,'fixture',{now:()=>NOW,storageHealth:health}),/storage critical/);assert(!fs.existsSync(file));
 fs.unlinkSync(core);fs.writeFileSync(file,Buffer.alloc(96));health.invalidate();const before=fs.readFileSync(file);assert.throws(()=>new Store(file,'fixture',{now:()=>NOW,storageHealth:health}),/storage critical/);assert.deepEqual(fs.readFileSync(file),before);
});
test('receipt lookups and all bounded maintenance selections use indexed SEARCH plans',t=>{
 const f=fixture(t);for(const [sql,args]of [
  ['SELECT event_id FROM receipts WHERE event_id=?',['0'.repeat(64)]],
  ['SELECT key,bytes FROM alerts WHERE status=? AND updated<? ORDER BY updated,key LIMIT 32',['resolved',NOW]],
  ['SELECT event_id,bytes FROM receipts WHERE created<? ORDER BY created,event_id LIMIT 32',[NOW]],
  ['SELECT id,bytes FROM audit WHERE created<? ORDER BY created,id LIMIT 32',[NOW]]
 ]){const detail=f.store.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail).join(';');assert.match(detail,/SEARCH/);assert.doesNotMatch(detail,/SCAN |TEMP B-TREE/);}
});
test('record/receipt/audit commit together and duplicate/conflicting replay stays idempotent after reopen',t=>{const f=fixture(t),r=f.store.deliver(signal(),1);assert.equal(r.outcome,'opened');assert.equal(f.store.state().alerts_count,1);assert.equal(f.store.state().receipts_count,1);assert.equal(f.store.state().audit_count,1);f.store.close();const s=f.open();assert.equal(s.deliver(signal(),1).duplicate,true);assert.equal(s.get(r.key).count,1);assert.equal(s.state().audit_count,1);assert.throws(()=>s.deliver({...signal(),observed:401},1),/event-conflict/);assert.equal(s.db.isTransaction,false);});
test('lifecycle transitions and audit preserve revision,mute and unresolved semantics across restart',t=>{const f=fixture(t),key=f.store.deliver(signal(),1).key;assert(f.store.unresolved(key,1));let r=f.store.transition(key,'acknowledge',{revision:0});r=f.store.transition(key,'mute',{revision:r.revision,untilMs:NOW+1000});assert.equal(r.status,'acknowledged');assert(f.store.unresolved(key,1));assert.throws(()=>f.store.transition(key,'resolve',{revision:0}),/revision-conflict/);f.store.close();const s=f.open();r=s.get(key);assert.equal(r.muteUntilMs,NOW+1000);r=s.transition(key,'resolve',{revision:r.revision});assert(!s.unresolved(key,1));assert.throws(()=>s.transition(key,'notification-queued',{revision:r.revision}),/queue-unavailable/);assert.equal(s.state().audit_count,4);});
test('epoch invalidation is durable and cannot resurrect stale evidence or invent current incidents',t=>{const f=fixture(t),key=f.store.deliver(signal(),1).key;f.store.advanceEpoch(2);assert.equal(f.store.get(key).evidenceState,'invalidated');assert(!f.store.unresolved(key,2));assert.throws(()=>f.store.unresolved(key,1),/epoch-context/);assert.throws(()=>f.store.advanceEpoch(1),/epoch-regression/);assert.throws(()=>f.store.deliver(signal(1),3),/epoch-context/);f.store.close();const s=f.open();assert.equal(s.state().epoch,2);assert.equal(s.get(key).status,'open');});
test('audit cap and trigger failures roll back receipt and alert, not merely the final audit write',t=>{const f=fixture(t);f.store.db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'fixture fault');END");assert.throws(()=>f.store.deliver(signal(),1),/fixture fault/);assert.equal(f.store.state().alerts_count,0);assert.equal(f.store.state().receipts_count,0);assert.equal(f.store.db.prepare('SELECT count(*) n FROM alerts').get().n,0);f.store.db.exec('DROP TRIGGER reject_audit');f.store.db.prepare('UPDATE state SET audit_count=?').run(L.audit);assert.throws(()=>f.store.deliver(signal(),1),/storage-budget/);assert.equal(f.store.state().alerts_count,0);assert.equal(f.store.state().receipts_count,0);assert.equal(f.store.db.isTransaction,false);});
test('SQLite BUSY and storage guard release failed writes without partial state',t=>{const f=fixture(t),lock=new DatabaseSync(f.file);try{lock.exec('BEGIN IMMEDIATE');assert.throws(()=>f.store.deliver(signal(),1),e=>(e.errcode&255)===5);assert.equal(f.store.db.isTransaction,false);}finally{lock.exec('ROLLBACK');lock.close();}f.store.storageHealth={assertWritable(){throw Error('fixture pressure');}};assert.throws(()=>f.store.deliver(signal(),1),/fixture pressure/);assert.equal(f.store.state().alerts_count,0);});
test('actual SQLITE_FULL preserves cached accounting and permits explicit later retry',t=>{const f=fixture(t),pages=f.store.db.prepare('PRAGMA page_count').get().page_count;f.store.db.exec('PRAGMA max_page_count='+pages);let failed=-1;for(let i=0;i<100;i++){const before=f.store.state();try{f.store.deliver(signal(i),1);}catch(e){assert.equal(e.errcode&255,13);failed=i;assert.deepEqual(f.store.state(),before);break;}}assert(failed>=0);assert.equal(f.store.db.isTransaction,false);f.store.db.exec('PRAGMA max_page_count=4096');assert.equal(f.store.deliver(signal(failed),1).outcome,'opened');});
test('resolved-only bounded pruning cannot reopen expired input after receipts have been purged',t=>{const f=fixture(t),key=f.store.deliver(signal(),1).key;f.store.transition(key,'resolve',{revision:0});f.setNow(NOW+29*86400000);assert(f.store.prune().removed>0);assert.equal(f.store.get(key),null);assert.equal(f.store.deliver(signal(),1).outcome,'stale-input');assert.equal(f.store.get(key),null);});
test('owner/schema/instance fencing and corrupt body cannot silently overwrite persisted state',t=>{const f=fixture(t),key=f.store.deliver(signal(),1).key,other=f.open();assert.throws(()=>f.store.deliver(signal(1),1),/stale-writer/);assert.throws(()=>new Store(f.file,'other',{now:()=>NOW}),/instance/);other.db.exec("UPDATE alerts SET hash='corrupt'");assert.throws(()=>other.get(key),/corrupt-record/);assert.equal(other.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');});

import {firstSeenHash as hash} from '../server/security-first-seen-data.js';
import {validateAlertRecord,validateAlertPage} from '../public/security-alert-ui.js';
function infoFixture(n=1,sequence=1){const ticketKey=hash('ticket'+n),core={version:1,ticketKey,instance:'fixture',namespace:{version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1},value:`n${n}.example`,firstMs:(NOW-2*W)+1000,fromMs:(NOW-2*W),toMs:(NOW-2*W)+300000,generation:1,observationSequence:1,atSequence:sequence,sealFingerprint:'b'.repeat(64),baselineFromMs:(NOW-2*W)-604800000,baselineToMs:(NOW-2*W),observedWindows:2016,requiredWindows:2016,coverage:'captured-passive-cursor-windows',completeTraffic:false,firstEver:false};return {...core,id:hash(JSON.stringify(['first-seen-info',1,ticketKey])),revision:hash(JSON.stringify(core))};}
test('First Seen restores the original receipt across restart and never reopens a resolved incident on retry',t=>{
 const f=fixture(t),s=f.store,e=infoFixture();
 assert.equal(s.firstSeenInfo(e,1,{lookupOnly:true}),null);
 const ack=s.firstSeenInfo(e,1);
 assert.equal(ack.eventId,e.id);
 assert.equal(ack.outcome,'opened');
 assert.equal(ack.duplicate,false);
 const page=validateAlertPage(s.list({indicator:'first-seen',severity:'info'}));
 assert.equal(page.items.length,1);
 const info=page.items[0];
 assert.equal(info.latest.value,e.value);
 assert.equal(info.latest.firstEver,false);
 assert.equal(s.list({indicator:'volume-increase'}).items.length,0);
 assert.equal(s.auditPage().items.length,1);
 for(const patch of [{firstEver:true},{completeTraffic:true},{observedWindows:20},{value:'<script>'}])
  assert.throws(()=>validateAlertRecord({...info,latest:{...info.latest,...patch}}));
 s.transition(info.key,'resolve',{revision:0});
 const next=f.open();
 assert.deepEqual(next.firstSeenInfo(e,1,{lookupOnly:true}),{...ack,duplicate:true});
 assert.deepEqual(next.firstSeenInfo(e,1),{...ack,duplicate:true});
 assert.equal(next.get(info.key).status,'resolved');
 assert.equal(next.state().receipts_count,1);
 assert.equal(next.state().audit_count,2);
 assert.throws(()=>next.firstSeenInfo(infoFixture(1,2),1),/event-conflict/);
 next.advanceEpoch(2);
 assert.equal(next.get(info.key).evidenceState,'invalidated');
 assert.deepEqual(next.firstSeenInfo(e,1,{lookupOnly:true}),{...ack,duplicate:true});
 const {duplicate,...original}=ack;
 const before=fs.readFileSync(f.file);
 assert.deepEqual(next.recoverFirstSeenInfo({eventId:e.id,fingerprint:e.revision}),original);
 assert.equal(next.recoverFirstSeenInfo({eventId:infoFixture(2).id,fingerprint:infoFixture(2).revision}),null);
 assert.throws(()=>next.recoverFirstSeenInfo({eventId:e.id,fingerprint:'c'.repeat(64)}),/corrupt-receipt/);
 assert.equal(next.db.isTransaction,false);
 assert.deepEqual(fs.readFileSync(f.file),before);
 assert.throws(()=>next.firstSeenInfo(infoFixture(2),1),/epoch-context/);
});
test('Info audit fault rolls back incident, receipt and quota counters together',t=>{
 const f=fixture(t),s=f.store,e=infoFixture();
 s.db.exec("CREATE TRIGGER reject_info BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'info audit fault');END");
 assert.throws(()=>s.firstSeenInfo(e,1),/info audit fault/);
 assert.equal(s.state().alerts_count,0);
 assert.equal(s.state().receipts_count,0);
 assert.equal(s.firstSeenInfo(e,1,{lookupOnly:true}),null);
 s.db.exec('DROP TRIGGER reject_info');
 f.setNow(NOW+86400000);
 assert.throws(()=>s.firstSeenInfo(e,1),/stale-info/);
 assert.equal(s.db.isTransaction,false);
});
