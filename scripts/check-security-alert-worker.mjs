import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {createSecurityCoreService} from '../server/security-core-service.js';import {SecurityAggregationBucket} from '../server/security-aggregation.js';import {volumeAlertKey} from '../server/security-alert-lifecycle.js';
const START=Date.UTC(2026,11,7,9),W=300000,DAY=86400000,SCOPE={kind:'client',id:'192.0.2.1'},KEY=volumeAlertKey('fixture',SCOPE);
function fixture(t,extra={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-alert-worker-')),file=path.join(dir,'security-core.sqlite'),alertFile=path.join(dir,'security-alerts.sqlite'),services=[];let at=START+1000,next,block;
 const open=(options={})=>{const s=createSecurityCoreService({file,instance:'fixture',enabled:true,mode:'continuous',alertCenter:true,available:()=>true,now:()=>at,...extra,...options});services.push(s);return s;};let service=open();
 t.after(async()=>{for(const s of services)await s.close();fs.rmSync(dir,{recursive:true,force:true});});
 const f={dir,file,alertFile,open,get service(){return service;},setNow:n=>at=n,
  replace(options={}){service=open(options);next=undefined;return service;},
  async save(from,n){at=Math.max(at,from+1000);assert(!(await service.prune()).error);const b=new SecurityAggregationBucket({instance:'fixture',fromMs:from});for(let i=0;i<n;i+=32){if(next===undefined||next+32>block.last){const reserved=await service.reserveTickets();assert(!reserved.error,reserved.error);block=reserved.result;next=block.first;}b.record(Array.from({length:Math.min(32,n-i)},()=>({id:next++,timestampMs:from+1000,mode:'live',client:SCOPE.id,assignment:null,domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false})));}assert(!(await service.begin(from,1)).error);assert(!(await service.writeHot(from,1,b.checkpoint())).error);at=from+W+120000;},
  controls:from=>({quality:{fromMs:from,toMs:from+W,coverage:'observed',collector:'ready'}}),
  async drain(from){for(let i=0;i<8;i++){const value=await service.step(f.controls(from));assert(!value.error,value.error);if(value.result.state==='consumed')return value.result;assert(['delayed','pending'].includes(value.result.state),JSON.stringify(value));await new Promise(r=>setTimeout(r,5));}assert.fail('scheduler did not finish in bounded attempts');},
  async mature(){for(let d=0;d<10;d++){if([0,6].includes(new Date(START+d*DAY).getUTCDay()))continue;for(let i=0;i<4;i++){const from=START+d*DAY+i*W;await f.save(from,100);await f.drain(from);}}const from=START+10*DAY;await f.save(from,400);await f.drain(from);await f.save(from+W,400);return from+W;}
 };return f;
}
test('AlertStore is literal opt-in; disabled reads/actions/step create no alert DB',async t=>{
 const f=fixture(t);for(const alertCenter of [false,'true',undefined]){const s=f.open({alertCenter});assert.equal((await s.getAlert(KEY)).error,'security-core-alert-disabled');assert.equal((await s.step()).error,'security-core-alert-disabled');assert.equal((await s.pruneAlerts()).error,'security-core-alert-disabled');assert.equal((await s.transitionAlert(KEY,'resolve',{revision:0})).outcome,'not-started');assert.equal(s.stats().starts,0);assert(!(await s.start()).error);assert(!fs.existsSync(f.alertFile));await s.close();}
});
test('real worker requires exact-window quality and guards primitive evaluation from bypassing lifecycle',async t=>{
 const f=fixture(t),s=f.service;await f.save(START,100);assert(fs.existsSync(f.alertFile));assert.equal((await s.step()).result.state,'awaiting-quality');assert.equal((await s.step(f.controls(START+W))).result.state,'awaiting-quality');assert.equal((await s.readHot(START)).result.finalized,0);
 assert.equal((await s.step({quality:{...f.controls(START).quality,extra:true}})).error,'security-core-quality-required');for(const promise of [s.finalize(START,{coverage:'observed',collector:'ready'}),s.evaluate(START,SCOPE,{unresolved:false})])assert.equal((await promise).error,'security-core-scheduler-mode');
 await f.drain(START);assert.equal((await s.getAlert(KEY)).result,null);assert.equal((await s.readHot(START)).result.consumed,1);assert(!(await s.pruneAlerts()).error);
});
test('actual mature worker opens alerts, persists revision actions and invalidates on late loss and restart',async t=>{
 const f=fixture(t),from=await f.mature();await f.drain(from);let r=await f.service.getAlert(KEY);assert.equal(r.result.status,'open');assert.equal(r.result.count,1);const ack=await f.service.transitionAlert(KEY,'acknowledge',{revision:0});assert.equal(ack.result.status,'acknowledged');assert.equal((await f.service.transitionAlert(KEY,'resolve',{revision:0})).error,'security-core-alert-revision-conflict');
 assert(!(await f.service.noteLoss(from,from+W)).error);r=await f.service.getAlert(KEY);assert.equal(r.result.evidenceState,'invalidated');assert.equal(r.result.status,'acknowledged');await f.service.close({clean:true});const next=f.replace();r=await next.getAlert(KEY);assert.equal(r.result.count,1);assert.equal(r.result.evidenceState,'invalidated');assert.equal(r.result.status,'acknowledged');
});
test('AlertStore SQLite BUSY retains unconsumed Core evaluation and explicit retry does not duplicate',async t=>{
 const f=fixture(t),from=await f.mature(),lock=new DatabaseSync(f.alertFile);try{lock.exec('BEGIN IMMEDIATE');const r=await f.service.step(f.controls(from));assert.equal(r.error,'security-core-sqlite-busy');assert.equal(r.outcome,'unknown');assert.equal((await f.service.readHot(from)).result.consumed,0);}finally{lock.exec('ROLLBACK');lock.close();}await f.drain(from);assert.equal((await f.service.getAlert(KEY)).result.count,1);
});
test('failed cross-store epoch synchronization refuses stale current reads until explicit retry',async t=>{
 const f=fixture(t),from=await f.mature();await f.drain(from);const lock=new DatabaseSync(f.alertFile);try{lock.exec('BEGIN IMMEDIATE');const result=await f.service.noteLoss(from,from+W);assert.equal(result.error,'security-core-sqlite-busy');assert.equal(result.outcome,'unknown');assert.equal((await f.service.getAlert(KEY)).error,'security-core-alert-epoch-context-required');}finally{lock.exec('ROLLBACK');lock.close();}
 assert(!(await f.service.noteLoss(from,from+W)).error);const record=(await f.service.getAlert(KEY)).result;assert.equal(record.epoch,1);assert.equal(record.evidenceState,'invalidated');assert.equal(record.count,1);
 const db=new DatabaseSync(f.alertFile);try{assert.equal(db.prepare('SELECT epoch FROM state').get().epoch,2);}finally{db.close();}
});
for(const interruption of ['timeout','cancel'])test('whole worker '+interruption+' after AlertStore commit stays unknown and restart invalidates uncertain evidence',async t=>{
 const f=fixture(t,{deadlineMs:interruption==='timeout'?500:2000,workerUrl:new URL('./security-core-worker-fixture.mjs',import.meta.url)});fs.writeFileSync(f.file+'.fault','alert-commit-stall');const from=await f.mature(),abort=new AbortController();let pending;
 // A valid 50ms cooperative yield may precede delivery. Drive that result, never
 // replay an unknown mutation or assume the first step already reached the stall.
 for(let attempt=0;attempt<8;attempt++){let settled;pending=f.service.step(f.controls(from),{signal:abort.signal});void pending.then(value=>{settled=value;});const deadline=Date.now()+2500;
  while(!fs.existsSync(f.file+'.entered')&&!settled&&Date.now()<deadline)await new Promise(r=>setTimeout(r,5));if(fs.existsSync(f.file+'.entered'))break;
  assert(settled,'worker did not return or reach the bounded stall');assert(!settled.error,JSON.stringify(settled));assert(['delayed','pending'].includes(settled.result?.state),JSON.stringify(settled));await new Promise(r=>setTimeout(r,5));
 }
 assert(fs.existsSync(f.file+'.entered'),'scheduler did not reach delivery in eight bounded steps');
 if(interruption==='cancel'){const queued=f.service.getAlert(KEY);abort.abort();assert.equal((await queued).outcome,'not-started');}
 const r=await pending;assert.equal(r.error,interruption==='timeout'?'security-core-worker-timeout':'security-core-cancelled');assert.equal(r.outcome,'unknown');assert.equal(fs.readFileSync(f.file+'.entered','utf8'),'alert-committed');assert.equal(f.service.stats().starts,1);await f.service.close();assert.equal(f.service.stats().workerAlive,false);
 const next=f.replace({workerUrl:new URL('../server/security-core-worker.js',import.meta.url),deadlineMs:2000});const read=await next.readHot(from);assert.equal(read.result.incomplete,1);assert.equal(read.result.consumed,0);assert.equal((await next.step(f.controls(from))).result.state,'degraded');const db=new DatabaseSync(f.alertFile);try{assert.equal(db.prepare('SELECT alerts_count n FROM state').get().n,1);assert.equal(db.prepare('SELECT receipts_count n FROM state').get().n,1);assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');const key=db.prepare('SELECT key FROM alerts').get().key;const record=await next.getAlert(key);assert.equal(record.result.count,1);assert.equal(record.result.status,'open');assert.equal(record.result.evidenceState,'invalidated');}finally{db.close();}
});
test('active AlertStore companion pressure blocks scheduler and lifecycle writes until explicit recovery',async t=>{
 const f=fixture(t);await f.service.close();f.replace({storage:{analyticsFile:path.join(f.dir,'analytics.sqlite'),quotaBytes:1048576,minFreeBytes:0}});await f.save(START,100);
 const companion=f.alertFile+'-wal';fs.writeFileSync(companion,Buffer.alloc(1048576));assert.equal((await f.service.step(f.controls(START))).error,'security-core-storage-pressure');assert.equal((await f.service.readHot(START)).result.consumed,0);assert.equal((await f.service.transitionAlert(KEY,'resolve',{revision:0})).error,'security-core-storage-pressure');
 fs.unlinkSync(companion);await new Promise(r=>setTimeout(r,1050));await f.drain(START);assert.equal((await f.service.getAlert(KEY)).result,null);assert(!(await f.service.close({clean:true})).error);
});
test('lost committed lifecycle ACK stays unknown; restarted worker preserves revision and rejects blind replay',async t=>{
 const f=fixture(t,{deadlineMs:500,workerUrl:new URL('./security-core-worker-fixture.mjs',import.meta.url)});fs.writeFileSync(f.file+'.fault','lost-alert-transition');const from=await f.mature();await f.drain(from);const r=await f.service.transitionAlert(KEY,'acknowledge',{revision:0});assert.equal(r.outcome,'unknown');assert.equal(r.error,'security-core-worker-timeout');await f.service.close();const next=f.replace({workerUrl:new URL('../server/security-core-worker.js',import.meta.url),deadlineMs:2000});assert.equal((await next.getAlert(KEY)).result.revision,1);assert.equal((await next.getAlert(KEY)).result.status,'acknowledged');assert.equal((await next.transitionAlert(KEY,'acknowledge',{revision:0})).error,'security-core-alert-revision-conflict');
});
test('global quota counts preexisting AlertStore before opening Core; wrong Core path cannot create either DB',async t=>{
 const f=fixture(t),ledger=path.join(f.dir,'analytics.sqlite');fs.writeFileSync(f.alertFile,Buffer.alloc(96000));const before=fs.readFileSync(f.alertFile),s=f.open({storage:{analyticsFile:ledger,quotaBytes:100000,minFreeBytes:0}});assert.equal((await s.start()).error,'security-core-storage-pressure');await s.close();assert(!fs.existsSync(f.file));assert.deepEqual(fs.readFileSync(f.alertFile),before);
 fs.unlinkSync(f.alertFile);const wrong=f.open({file:path.join(f.dir,'wrong.sqlite'),storage:{analyticsFile:ledger,quotaBytes:1048576,minFreeBytes:0}});assert.equal((await wrong.start()).error,'security-core-storage-scope');await wrong.close();assert(!fs.existsSync(f.alertFile));assert(!fs.existsSync(path.join(f.dir,'wrong.sqlite')));
});

import {firstSeenHash as hash} from '../server/security-first-seen-data.js';
const NOW=START+2*W;
function infoFixture(n=1,sequence=1){const ticketKey=hash('ticket'+n),core={version:1,ticketKey,instance:'fixture',namespace:{version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1},value:`n${n}.example`,firstMs:(NOW-2*W)+1000,fromMs:(NOW-2*W),toMs:(NOW-2*W)+300000,generation:1,observationSequence:1,atSequence:sequence,sealFingerprint:'b'.repeat(64),baselineFromMs:(NOW-2*W)-604800000,baselineToMs:(NOW-2*W),observedWindows:2016,requiredWindows:2016,coverage:'captured-passive-cursor-windows',completeTraffic:false,firstEver:false};return {...core,id:hash(JSON.stringify(['first-seen-info',1,ticketKey])),revision:hash(JSON.stringify(core))};}
test('real Core worker records First Seen once and recovers a lost reply through receipt lookup',async t=>{
 const f=fixture(t),s=f.service,e=infoFixture();
 f.setNow(NOW);
 const context=await s.coreState();
 assert(!context.error,context.error);
 const epoch=context.result.epoch;
 const identity={eventId:e.id,fingerprint:e.revision};
 assert.equal((await s.recoverFirstSeenInfo(identity)).result,null);
 const empty=await s.lookupFirstSeenInfo(e,epoch);
 assert.equal(empty.result,null,JSON.stringify(empty));
 const receipt=await s.firstSeenInfo(e,epoch);
 assert(!receipt.error,receipt.error);
 assert.equal(receipt.result.eventId,e.id);
 assert.equal(receipt.result.duplicate,false);
 const lookup=await s.lookupFirstSeenInfo(e,epoch);
 assert.deepEqual(lookup.result,{...receipt.result,duplicate:true});
 const page=await s.listAlerts({indicator:'first-seen'});
 assert.equal(page.result.items.length,1);
 assert.equal(page.result.items[0].severity,'info');
 assert((await s.firstSeenInfo(infoFixture(2),epoch+1)).error);
 const restored=await s.recoverFirstSeenInfo(identity);
 assert.equal(restored.result.receiptId,receipt.result.receiptId);
 assert.equal(restored.result.epoch,epoch);
 assert((await s.recoverFirstSeenInfo({...identity,fingerprint:'e'.repeat(64)})).error);
 assert.equal((await s.listAlerts({indicator:'first-seen'})).result.items.length,1);
 const disabled=f.open({alertCenter:false});
 assert.equal((await disabled.firstSeenInfo(e,epoch)).outcome,'not-started');
});
