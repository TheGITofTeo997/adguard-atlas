import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {SecurityCoreStore as Store,SECURITY_CORE_LIMITS as L} from '../server/security-core-store.js';
import {SecurityAggregationBucket as Bucket} from '../server/security-aggregation.js';
const START=Date.UTC(2026,11,7,9),WIDTH=300000,DAY=86400000,QUALITY={coverage:'observed',collector:'ready'};
const SCOPE={kind:'client',id:'192.0.2.1'};
test('prepared cache reuses one finalized counter set across scopes and rules without retaining a reader',t=>{const f=fixture(t);f.save();let reads=0;const read=f.store.readHot.bind(f.store);f.store.readHot=(...args)=>{reads++;return read(...args);};f.store.evaluate(START,SCOPE,{unresolved:false});f.store.evaluate(START,{kind:'instance',id:'fixture'},{unresolved:false});const changed=f.store.evaluate(START,SCOPE,{unresolved:false,rule:{factor:4}});assert.equal(changed.assessment.rule.factor,4);assert.equal(reads,1);assert.equal(f.store.db.isTransaction,false);const lock=new DatabaseSync(f.file);try{lock.exec('BEGIN EXCLUSIVE;ROLLBACK');}finally{lock.close();}});
test('prepared cache rejects lost coverage, metadata hash changes and stale owners before reuse',t=>{for(const fault of ['loss','hash','owner']){const f=fixture(t);f.save();f.store.evaluate(START,SCOPE,{unresolved:false});if(fault==='loss'){f.store.noteLoss(START,START+WIDTH);assert.throws(()=>f.store.evaluate(START,SCOPE,{unresolved:false}),/not-finalized/);}else if(fault==='hash'){f.store.db.exec("UPDATE hot SET hash='corrupt'");assert.throws(()=>f.store.evaluate(START,SCOPE,{unresolved:false}),/corrupt-checkpoint/);}else{f.store.db.exec("UPDATE state SET owner='other'");assert.throws(()=>f.store.evaluate(START,SCOPE,{unresolved:false}),/stale-writer/);}assert.equal(f.store.db.isTransaction,false);}});
test('bounded evaluation batch decodes once, matches serial results and replays idempotently',t=>{const f=fixture(t);f.save();const items=[{scope:{kind:'instance',id:'fixture'},unresolved:false},{scope:SCOPE,unresolved:false}],read=f.store.readHot.bind(f.store);let reads=0;f.store.readHot=(...args)=>{reads++;return read(...args);};const batch=f.store.evaluateBatch(START,items);assert.equal(reads,1);assert.equal(batch.complete,true);assert.equal(batch.processed,2);for(let i=0;i<items.length;i++)assert.deepEqual(f.store.evaluate(START,items[i].scope,{unresolved:false}).assessment,batch.results[i].assessment);assert(f.store.evaluateBatch(START,items).results.every(r=>r.duplicate));assert.equal(f.store.db.isTransaction,false);});
test('batch cancellation between scopes keeps committed prefix replayable and never pins a transaction',t=>{const f=fixture(t);f.save();const items=[{scope:{kind:'instance',id:'fixture'},unresolved:false},{scope:SCOPE,unresolved:false}];let checks=0;assert.throws(()=>f.store.evaluateBatch(START,items,{cancelled:()=>++checks>2}),/cancelled/);assert.equal(f.store.state().evaluations_count,1);assert.equal(f.store.db.isTransaction,false);const replay=f.store.evaluateBatch(START,items);assert.equal(replay.results[0].duplicate,true);assert.equal(replay.results[1].duplicate,false);});
test('batch budgets and cooperative time exhaustion are explicit rather than truncated exact results',t=>{const f=fixture(t);f.save();const item={scope:SCOPE,unresolved:false};assert.throws(()=>f.store.evaluateBatch(START,Array(17).fill(item)),/batch-budget/);assert.throws(()=>f.store.evaluateBatch(START,[item,item]),/batch-budget/);let calls=0;const r=f.store.evaluateBatch(START,[item],{clock:()=>calls++?51:0});assert.equal(r.processed,0);assert.equal(r.remaining,1);assert.equal(r.complete,false);assert.equal(f.store.state().evaluations_count,0);});
test('maintenance and point lookups use indexed SEARCH paths; known loss does not repeatedly invalidate epochs',t=>{
 const f=fixture(t),s=f.store;for(const table of ['baselines','continuity'])for(const [sql,args]of [[`SELECT key,bytes FROM ${table} WHERE epoch<? ORDER BY epoch,updated,key LIMIT 64`,[2]],[`SELECT key,bytes FROM ${table} WHERE epoch=? AND updated<? ORDER BY updated,key LIMIT ?`,[2,START,64]],[`SELECT payload FROM ${table} WHERE key=?`,['fixture']]]){const plan=s.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args).map(r=>r.detail).join(' ');assert.match(plan,/SEARCH/);assert.doesNotMatch(plan,/SCAN/);}
 f.save();f.evaluateAll();s.noteLoss(START,START+WIDTH);const epoch=s.state().epoch;s.noteLoss(START,START+WIDTH);assert.equal(s.state().epoch,epoch);assert.equal(s.db.isTransaction,false);
});
function fixture(t,initial={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-security-store-')),file=path.join(dir,'security.sqlite'),stores=[];let at=START+1000,store,block,next;
 t.after(()=>{for(const s of stores)try{s.close();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
 const open=(options={})=>{store=new Store(file,'fixture',{now:()=>at,...options});stores.push(store);return store;};open(initial);
 const f={dir,file,get store(){return store;},get at(){return at;},setNow:n=>at=n,open,
  bucket(from=START,n=1,patch={}){const b=new Bucket({instance:'fixture',fromMs:from});for(let i=0;i<n;i+=32){const facts=Array.from({length:Math.min(32,n-i)},()=>{if(next===undefined||next>block.last){block=store.reserveTickets();next=block.first;}return {id:next++,timestampMs:from+1000,mode:'live',client:SCOPE.id,assignment:null,domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false,...patch};});b.record(facts);}return b;},
  save(from=START,n=1,patch={},quality=QUALITY){at=Math.max(at,from+1000);store.prune();const b=this.bucket(from,n,patch);store.begin(from,1);store.writeHot(1,b.checkpoint());at=Math.max(at,from+WIDTH+L.latenessMs);store.finalize(from,quality);return b;},
  evaluateAll(from=START,options={unresolved:false}){const value=store.readHot(from);const results=Bucket.restore(value.checkpoint).buckets().map(r=>store.evaluate(from,r.bucket.scope,options));store.acknowledge(from,{rule:options.rule});return results;}};return f;
}
test('isolated schema, instance/window guards and journal/page bounds do not touch an M0 database',t=>{
 const f=fixture(t);assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,1);assert.equal(f.store.db.prepare('PRAGMA journal_mode').get().journal_mode,'delete');assert.equal(f.store.db.prepare('PRAGMA busy_timeout').get().timeout,0);assert.equal(f.store.db.prepare('PRAGMA synchronous').get().synchronous,2);
 assert.throws(()=>new Store(f.file,'other',{now:()=>f.at}),/instance-or-window/);assert.throws(()=>new Store(f.file,'fixture',{bucketMinutes:10,now:()=>f.at}),/instance-or-window/);assert.throws(()=>new Store(path.join(f.dir,'one.sqlite'),'fixture',{bucketMinutes:1}),/window-budget/);
 const other=path.join(f.dir,'raw.sqlite'),raw=new DatabaseSync(other);raw.exec('CREATE TABLE dns_events(id INTEGER PRIMARY KEY);PRAGMA application_id=123;PRAGMA user_version=3');raw.close();const before=fs.readFileSync(other);assert.throws(()=>new Store(other,'fixture'),/schema/);assert.deepEqual(fs.readFileSync(other),before);
});
test('pending before snapshot, exact replay, reserved tickets and monotonic counters are durable',t=>{
 const f=fixture(t),s=f.store,b=f.bucket();s.begin(START,1);assert.equal(s.readHot(START).pending,1);assert.equal(s.readHot(START).checkpoint,null);s.writeHot(1,b.checkpoint());assert.equal(s.readHot(START).sequence,1);assert.equal(s.writeHot(1,b.checkpoint()).duplicate,true);
 const more=f.bucket(START,1);more.record([{id:b.receipts[0][0],timestampMs:START+1000,mode:'live',client:SCOPE.id,assignment:null,domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false}]);s.begin(START,2);s.writeHot(2,more.checkpoint());assert.equal(s.readHot(START).sequence,2);assert.throws(()=>s.writeHot(2,b.checkpoint()),/sequence-conflict/);
 s.begin(START,3);assert.throws(()=>s.writeHot(3,b.checkpoint()),/receipt-regression/);assert.equal(s.readHot(START).pending,1);assert.equal(s.readHot(START).sequence,2);assert.equal(s.db.isTransaction,false);
});
test('unreserved and cross-bucket ticket reuse are refused without modifying accepted snapshots',t=>{
 const f=fixture(t),s=f.store,b=new Bucket({instance:'fixture',fromMs:START});b.record([{id:1,timestampMs:START+1,mode:'live',client:null,assignment:null,domain:null,recordType:null,status:null,filteringKnown:null,filtered:null}]);s.begin(START,1);assert.throws(()=>s.writeHot(1,b.checkpoint()),/ticket-unreserved/);s.reserveTickets();s.writeHot(1,b.checkpoint());f.setNow(START+WIDTH+1);const next=new Bucket({instance:'fixture',fromMs:START+WIDTH});next.record([{id:1,timestampMs:START+WIDTH+1,mode:'live',client:null,assignment:null,domain:null,recordType:null,status:null,filteringKnown:null,filtered:null}]);s.begin(START+WIDTH,1);assert.throws(()=>s.writeHot(1,next.checkpoint()),/cross-bucket-ticket/);
});
test('finalization requires explicit quality, lateness grace and a stable snapshot',t=>{
 const f=fixture(t),s=f.store,b=f.bucket();s.begin(START,1);s.writeHot(1,b.checkpoint());assert.throws(()=>s.finalize(START),/quality-required/);assert.throws(()=>s.finalize(START,QUALITY),/not-finalizable/);assert.throws(()=>s.evaluate(START,SCOPE,{unresolved:false}),/not-finalized/);
 f.setNow(START+WIDTH+L.latenessMs);s.finalize(START,QUALITY);assert.throws(()=>s.finalize(START,{coverage:'unknown',collector:'degraded'}),/quality-conflict/);assert.throws(()=>s.begin(START,2),/invalid-sequence/);assert.throws(()=>s.evaluate(START,SCOPE),/unresolved-required/);
 assert.throws(()=>s.evaluate(START,SCOPE,{unresolved:false,rule:{bucketMinutes:10}}),/rule-window/);assert.throws(()=>s.acknowledge(START,{rule:{bucketMinutes:10}}),/rule-window/);
});
test('evaluation, learning and continuity commit atomically and replay returns the persisted result',t=>{
 const f=fixture(t);f.save();const first=f.store.evaluate(START,SCOPE,{unresolved:false});assert.equal(first.assessment.state,'learning');assert(first.trained);const state=f.store.state();assert.equal(state.baselines_count,1);assert.equal(state.continuity_count,1);assert.equal(state.evaluations_count,1);const again=f.store.evaluate(START,SCOPE,{unresolved:false});assert.equal(again.duplicate,true);assert.deepEqual(again.assessment,first.assessment);assert.equal(f.store.state().baselines_count,1);
 assert.throws(()=>f.store.acknowledge(START),/evaluation-incomplete/);f.evaluateAll();assert.equal(f.store.readHot(START).consumed,1);
});
test('gap, degraded and unresolved quality never updates a baseline',t=>{
 for(const [quality,unresolved,expected]of [[{coverage:'gapped',collector:'ready'},false,'gap'],[{coverage:'observed',collector:'degraded'},false,'delayed'],[QUALITY,true,'delayed']]){const f=fixture(t);f.save(START,20,{},quality);const r=f.store.evaluate(START,SCOPE,{unresolved});assert.equal(r.assessment.state,expected);assert.equal(r.trained,false);assert.equal(f.store.state().baselines_count,0);}
});
test('clean restart preserves mature baseline but a coverage gap breaks candidate continuity',t=>{
 const f=fixture(t);for(let day=0;day<10;day++){if([0,6].includes(new Date(START+day*DAY).getUTCDay()))continue;for(let i=0;i<4;i++){const from=START+day*DAY+i*WIDTH;f.save(from,100);f.evaluateAll(from);}}
 const spike=START+10*DAY;f.save(spike,400);const first=f.store.evaluate(spike,SCOPE,{unresolved:false});assert.equal(first.assessment.state,'watch');assert.equal(first.trained,false);f.evaluateAll(spike);f.store.close({clean:true});f.open();
 f.save(spike+WIDTH,400);const gap=f.store.evaluate(spike+WIDTH,SCOPE,{unresolved:false});assert.equal(gap.assessment.state,'gap');assert.equal(gap.trained,false);f.evaluateAll(spike+WIDTH);
 f.save(spike+2*WIDTH,400);const resumed=f.store.evaluate(spike+2*WIDTH,SCOPE,{unresolved:false});assert.equal(resumed.assessment.state,'watch');assert.equal(resumed.assessment.expected,100);f.evaluateAll(spike+2*WIDTH);
 f.save(spike+3*WIDTH,400);const second=f.store.evaluate(spike+3*WIDTH,SCOPE,{unresolved:false});assert.equal(second.assessment.state,'anomalous');assert.equal(second.assessment.severity,'medium');assert.equal(second.assessment.expected,100);assert.equal(second.trained,false);
});
test('late loss invalidates dependent baseline epochs; a new future gap preserves earlier learning',t=>{
 const f=fixture(t);f.save();f.evaluateAll();const epoch=f.store.state().epoch;f.store.noteLoss(START+WIDTH,START+2*WIDTH);assert.equal(f.store.state().epoch,epoch);f.store.noteLoss(START,START+WIDTH);assert.equal(f.store.state().epoch,epoch+1);assert.throws(()=>f.store.evaluate(START,SCOPE,{unresolved:false}),/not-finalized/);
 f.setNow(START+2*WIDTH+1);f.store.discard(START);f.save(START+2*WIDTH);assert.equal(f.store.evaluate(START+2*WIDTH,SCOPE,{unresolved:false}).assessment.state,'learning');
});
test('owner fencing and unclean pending recovery cannot publish or learn a partial snapshot',t=>{
 const f=fixture(t),old=f.store,b=f.bucket();old.begin(START,1);old.writeHot(1,b.checkpoint());old.begin(START,2);const next=f.open();assert.equal(next.readHot(START).incomplete,1);assert.throws(()=>old.reserveTickets(),/stale-writer/);assert.throws(()=>next.evaluate(START,SCOPE,{unresolved:false}),/not-finalized/);assert.equal(next.state().baselines_count,0);
});
test('logical budget failure rolls back baseline and continuity alongside evaluation',t=>{
 const f=fixture(t);f.save();f.store.db.prepare('UPDATE state SET evaluations_count=?').run(L.evaluationRows);assert.throws(()=>f.store.evaluate(START,SCOPE,{unresolved:false}),/value-budget/);assert.equal(f.store.db.prepare('SELECT count(*) n FROM baselines').get().n,0);assert.equal(f.store.db.prepare('SELECT count(*) n FROM continuity').get().n,0);assert.equal(f.store.state().baselines_count,0);assert.equal(f.store.db.isTransaction,false);
});
test('actual SQLite BUSY and storage guard release failed transactions without partial writes',t=>{
 const f=fixture(t),lock=new DatabaseSync(f.file);try{lock.exec('BEGIN IMMEDIATE');assert.throws(()=>f.store.begin(START,1),e=>(e.errcode&255)===5);assert.equal(f.store.db.isTransaction,false);}finally{lock.exec('ROLLBACK');lock.close();}assert.equal(f.store.readHot(START),null);
 f.store.storageHealth={assertWritable(){throw Object.assign(Error('fixture pressure'),{code:'ATLAS_STORAGE_PRESSURE'});}};assert.throws(()=>f.store.begin(START,1),/fixture pressure/);assert.equal(f.store.readHot(START),null);
});
test('actual SQLITE_FULL rolls back snapshot replacement and allows an explicit later retry',t=>{
 const f=fixture(t),b=f.bucket(START,3000);for(let i=1;i<=127;i++)b.record([{id:4000+i,timestampMs:START+1,mode:'live',client:'10.0.0.'+i,assignment:null,domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false}]);assert(Buffer.byteLength(JSON.stringify(b.checkpoint()))>50000);f.store.begin(START,1);const pages=f.store.db.prepare('PRAGMA page_count').get().page_count;f.store.db.exec('PRAGMA max_page_count='+pages);assert.throws(()=>f.store.writeHot(1,b.checkpoint()),e=>(e.errcode&255)===13);assert.equal(f.store.readHot(START).pending,1);assert.equal(f.store.readHot(START).sequence,0);assert.equal(f.store.db.isTransaction,false);f.store.db.exec('PRAGMA max_page_count=8192');f.store.writeHot(1,b.checkpoint());assert.equal(f.store.readHot(START).sequence,1);
});
test('bounded hot slots require acknowledged processing or explicit loss, never silent eviction',t=>{
 const f=fixture(t);f.save();f.evaluateAll();f.save(START+WIDTH);f.evaluateAll(START+WIDTH);f.setNow(START+2*WIDTH+1);assert.throws(()=>f.store.begin(START+2*WIDTH,1),/hot-budget/);assert(f.store.prune().removed>0);f.store.begin(START+2*WIDTH,1);assert.equal(f.store.db.prepare('SELECT count(*) n FROM hot').get().n,2);
});
test('hash/byte corruption is rejected and no read transaction remains pinned',t=>{
 const f=fixture(t);f.save();const original=f.store.db.prepare('SELECT payload FROM hot WHERE from_ms=?').get(START).payload;f.store.db.prepare('UPDATE hot SET payload=? WHERE from_ms=?').run('x'.repeat(L.checkpointBytes+1),START);assert.throws(()=>f.store.readHot(START),/corrupt-checkpoint/);assert.equal(f.store.db.isTransaction,false);f.store.db.prepare('UPDATE hot SET payload=? WHERE from_ms=?').run(original,START);f.store.evaluate(START,SCOPE,{unresolved:false});f.store.db.exec("UPDATE baselines SET hash='corrupt'");f.evaluateAll();f.save(START+WIDTH);assert.throws(()=>f.store.evaluate(START+WIDTH,SCOPE,{unresolved:false}),/corrupt-value/);assert.equal(f.store.db.isTransaction,false);
});
test('pruning old baseline epochs is bounded and cached accounting is verified on reopen',t=>{
 const f=fixture(t);f.save();f.evaluateAll();f.store.noteLoss(START,START+WIDTH);const before=f.store.state().baselines_count;f.store.prune();assert.equal(f.store.state().baselines_count,0);assert(before>0);f.store.db.prepare('UPDATE state SET baselines_count=1').run();f.store.close();assert.throws(()=>f.open(),/corrupt-accounting/);
});
test('forced child termination after durable pending and after commit preserves honest recovery',async t=>{
 for(const mode of ['pending','committed']){const f=fixture(t),owner=f.store.owner,b=f.bucket(),checkpoint=path.join(f.dir,'checkpoint.json'),marker=path.join(f.dir,'entered');fs.writeFileSync(checkpoint,JSON.stringify(b.checkpoint()));
  const source=`import fs from 'node:fs';import {SecurityCoreStore} from ${JSON.stringify(new URL('../server/security-core-store.js',import.meta.url).href)};const [file,checkpoint,marker,owner,mode]=process.argv.slice(1);const s=new SecurityCoreStore(file,'fixture',{owner,now:()=>${START+1000}});s.begin(${START},1);if(mode==='committed')s.writeHot(1,JSON.parse(fs.readFileSync(checkpoint,'utf8')));fs.writeFileSync(marker,'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000);`;
  const child=spawn(process.execPath,['--input-type=module','-e',source,f.file,checkpoint,marker,owner,mode],{stdio:['ignore','pipe','pipe']});let error='';child.stderr.on('data',d=>error+=d);t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');});const deadline=Date.now()+5000;while(!fs.existsSync(marker)&&child.exitCode===null&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));assert(fs.existsSync(marker),error);const exit=once(child,'exit');child.kill('SIGKILL');await exit;
  f.store.close();const restarted=f.open(),saved=restarted.readHot(START);assert.equal(saved.incomplete,1);assert.equal(saved.sequence,mode==='committed'?1:0);if(mode==='committed')assert.deepEqual(saved.checkpoint.receipts,b.checkpoint().receipts);assert(restarted.reserveTickets().first>1);assert.equal(restarted.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(restarted.db.isTransaction,false);
 }
});

test('behavior preview shares finalized snapshots with volume and never commits learned values',t=>{
 const f=fixture(t),s=f.store,items=[{scope:SCOPE,unresolved:false}];
 const profiles=new Map(),read=s.readHot.bind(s);
 let reads=0;
 s.readHot=(...args)=>{reads++;return read(...args);};
 assert.throws(()=>s.profileBatch(START,items,{profiles}),/not-finalized/);
 f.save();
 const before=s.state(),page=s.profileBatch(START,items,{profiles});
 assert(page.complete);
 const first=page.results[0];
 assert.equal(first.trained,true);
 assert.equal(first.state.epoch,before.epoch);
 assert.equal(first.evidence.completeTraffic,false);
 assert.equal(profiles.size,0);
 profiles.set(first.context,first.state);
 assert.equal(s.profileBatch(START,items,{profiles}).results[0].reason,'duplicate');
 assert.equal(s.profileBatch(START,items,{profiles:new Map(),cancelled:()=>false,clock:()=>0}).processed,1);
 assert.equal(reads,1);
 assert.deepEqual(s.state(),before);
 assert.equal(s.db.isTransaction,false);
 assert.throws(()=>s.profileBatch(START,items,{profiles,cancelled:()=>true}),/cancelled/);
 assert.throws(()=>s.profileBatch(START,items,{profiles:new Map(Array.from({length:17},(_,i)=>[i,null]))}),/profile-budget/);
 s.evaluate(START,SCOPE,{unresolved:false});
 assert.equal(reads,1);
 s.noteLoss(START,START+WIDTH);
 assert.throws(()=>s.profileBatch(START,items,{profiles}),/not-finalized/);
});

test('behavior preview handles 193 scopes under the prepared cap in pages of 16 with one decode',t=>{
 const f=fixture(t),s=f.store,b=new Bucket({instance:'fixture',fromMs:START});
 const items=[],profiles=new Map(),assignment=i=>({version:1,revision:1,scope:'prepared-observed-source',
  segmentId:'segment'+i,status:'assigned',reason:'configured-cidr',name:'Synthetic segment',color:'#123456'});
 for(let i=0;i<128;i+=32){
  b.record(Array.from({length:32},(_,j)=>({
   id:i+j+1,timestampMs:START+1000,mode:'live',client:'192.0.2.'+(i+j+1),
   assignment:assignment((i+j)%64),domain:'synthetic.example',recordType:'AAAA',
   status:'NOERROR',filteringKnown:true,filtered:false
  })));
 }
 for(const row of b.buckets())items.push({scope:row.bucket.scope,unresolved:false});
 assert.equal(items.length,193);
 const read=s.readHot.bind(s);
 let reads=0;
 s.readHot=(...args)=>{reads++;return read(...args);};
 let issued=0;
 while(issued<128){
  const block=s.reserveTickets();
  assert.equal(block.first,issued+1);
  issued=block.last;
 }
 s.begin(START,1);
 s.writeHot(1,b.checkpoint());
 f.setNow(START+WIDTH+L.latenessMs);
 s.finalize(START,QUALITY);
 const before=s.state();
 let bytes=0;
 for(let i=0;i<items.length;i+=16){
  const page=s.profileBatch(START,items.slice(i,i+16),{profiles,clock:()=>0});
  assert(page.complete);
  for(const r of page.results){
   assert(r.trained);
   bytes+=Buffer.byteLength(JSON.stringify(r.state));
  }
 }
 t.diagnostic('193 cold profile states serialized bytes='+bytes);
 assert.equal(reads,1);
 assert.deepEqual(s.state(),before);
 assert.equal(s.db.isTransaction,false);
});

test('volume-only snapshots upgrade once on explicit profile demand and unresolved data stays frozen',t=>{
 const f=fixture(t),s=f.store,read=s.readHot.bind(s);
 f.save();
 let reads=0;
 s.readHot=(...args)=>{reads++;return read(...args);};
 const items=[{scope:SCOPE,unresolved:true}];
 s.evaluateBatch(START,items);
 assert.equal(reads,1);
 for(let i=0;i<2;i++){
  const r=s.profileBatch(START,items,{profiles:new Map()}).results[0];
  assert.equal(r.trained,false);
  assert.equal(r.evidence,null);
  assert.equal(r.state,null);
 }
 assert.equal(reads,2);
});

function enableBehavior(f){
 f.store.close({clean:true});
 return f.open({behavior:true});
}
test('profile opt-in extends only Core once and preserves the volume DB across disable/reopen',t=>{
 const f=fixture(t),s=f.store;
 assert.equal(s.db.prepare('PRAGMA user_version').get().user_version,1);
 assert.throws(()=>s.behavior.configure(SCOPE,'enroll',null),/profile-disabled/);
 f.save();f.evaluateAll();
 const baseline=s.state().baselines_count;
 const next=enableBehavior(f);
 assert.equal(next.db.prepare('PRAGMA user_version').get().user_version,2);
 assert.equal(next.state().baselines_count,baseline);
 next.behavior.configure(SCOPE,'enroll',null);
 next.close({clean:true});
 const off=f.open();
 assert.equal(off.behavior.keys.size,0);
 assert.throws(()=>off.behavior.inspect(SCOPE,START),/disabled/);
 assert.equal(off.state().baselines_count,baseline);
 assert.equal(enableBehavior(f).behavior.keys.size,1);
});
test('persistent client profile learns once, filters unresolved and partial evidence and resets only its own scope',t=>{
 const f=fixture(t,{behavior:true}),s=f.store,p=s.behavior,other={kind:'instance',id:'fixture'};
 const ticket=p.configure(SCOPE,'enroll',null);
 p.configure(other,'enroll',null);
 const from=ticket.sinceMs,items=[SCOPE,other].map(scope=>({scope,unresolved:false}));
 f.save(from,3);
 const batch=()=>s.evaluateBatch(from,items,{clock:()=>0});
 assert(batch().results.every(v=>v.behavior.trained));
 assert(batch().results.every(v=>v.duplicate&&!v.behavior));
 const read=p.inspect(SCOPE,from);
 assert.equal(read.profile.volume.samples,1);
 assert.equal(read.profile.volume.lastQueries,3);
 assert.throws(()=>p.configure(SCOPE,'reset',ticket.revision),/conflict/);
 const reset=p.configure(SCOPE,'reset',read.revision);
 assert.notEqual(reset.revision,read.revision);
 assert.equal(p.inspect(SCOPE,from).profile,null);
 assert.equal(p.inspect(other,from).profile.volume.samples,1);
 assert.equal(batch().results[0].duplicate,true);
 assert.equal(p.inspect(SCOPE,from).profile,null);
 assert.throws(()=>p.configure(SCOPE,'reset',read.revision),/conflict/);
 s.acknowledge(from);
 const save=(n,change,unresolved)=>{
  const at=from+n*WIDTH;
  f.save(at,1,change);
  const out=s.evaluateBatch(at,[{scope:SCOPE,unresolved}],{clock:()=>0}).results[0];
  f.evaluateAll(at,{unresolved});
  return out;
 };
 assert.equal(save(1,{},true).trained,false);
 assert.equal(save(2,{domain:null},false).behavior.trained,false);
 assert.equal(save(3,{},false).behavior.trained,true);
 const learned=p.inspect(SCOPE,from);
 assert(!s.db.prepare('SELECT payload FROM behavior_slots').all().some(r=>r.payload.includes(SCOPE.id)));
 assert.equal(learned.profile.volume.samples,1);
 const reopened=enableBehavior(f);
 assert.deepEqual(reopened.behavior.inspect(SCOPE,from).profile,learned.profile);
 assert.equal(reopened.behavior.configure(SCOPE,'remove',learned.revision).registered,false);
 assert.equal(reopened.behavior.keys.size,1);
 assert.equal(reopened.behavior.inspect(SCOPE,from).registered,false);
 assert.equal(reopened.db.isTransaction,false);
});
test('selected scope budget and stale writer fence prevent eviction or stale resets',t=>{
 const f=fixture(t),s=enableBehavior(f),p=s.behavior;
 const client=n=>({kind:'client',id:'192.0.2.'+n});
 for(let i=1;i<=8;i++)p.configure(client(i),'enroll',null);
 assert.throws(()=>p.configure(client(9),'enroll',null),/capacity/);
 const first=p.inspect(client(1),START);
 assert.equal(p.keys.size,8);
 assert.throws(()=>p.configure(client(1),'enroll',null),/conflict/);
 assert.throws(()=>p.configure(client(1),'remove',null),/conflict/);
 const next=f.open({behavior:true});
 assert.throws(()=>p.configure(client(1),'reset',first.revision),/stale-writer/);
 next.behavior.configure(client(1),'remove',first.revision);
 assert(next.behavior.configure(client(9),'enroll',null).registered);
 assert.equal(next.behavior.keys.size,8);
});
test('profile write rollback, owner replay and late loss do not contaminate volume',t=>{
 const f=fixture(t),s=enableBehavior(f),p=s.behavior;
 const {sinceMs:from}=p.configure(SCOPE,'enroll',null);
 f.save(from);
 const evaluate=()=>s.evaluateBatch(from,[{scope:SCOPE,unresolved:false}]).results[0];
 s.db.exec("CREATE TRIGGER reject_profile BEFORE UPDATE ON behavior_scopes BEGIN SELECT RAISE(ABORT,'write failure');END");
 assert.equal(evaluate().behavior.reason,'profile-unavailable');
 assert(p.inspect(SCOPE,from).degraded);
 assert(s.readEvaluation(from,SCOPE).trained);
 assert.equal(s.db.prepare('SELECT count(*) n FROM behavior_slots').get().n,0);
 assert.equal(s.db.isTransaction,false);
 s.db.exec('DROP TRIGGER reject_profile');
 const replay=evaluate();
 assert(replay.duplicate&&!replay.behavior);
 assert.equal(p.inspect(SCOPE,from).profile,null);
 s.noteLoss(from,from+WIDTH);
 assert.equal(p.inspect(SCOPE,from).profile,null);
 assert.throws(evaluate,/not-finalized/);
});

test('eight profiles by all 48 UTC slots fit the existing database and age out in pages of 16',t=>{
 const f=fixture(t,{behavior:true}),s=f.store,p=s.behavior;
 const selected=Array.from({length:8},(_,i)=>({kind:'client',id:'192.0.2.'+(i+1)}));
 for(const client of selected)p.configure(client,'enroll',null);
 const friday=Date.UTC(2026,11,11);
 const items=selected.map(scope=>({scope,unresolved:false}));
 const block=s.reserveTickets();
 let id=block.first;
 for(let h=0;h<48;h++){
  const from=friday+h*3600000;
  f.setNow(from+1000);
  s.prune();
  const b=new Bucket({instance:'fixture',fromMs:from});
  b.record(selected.map(scope=>({id:id++,timestampMs:from+1000,mode:'live',client:scope.id,
   assignment:null,domain:'slot.example',recordType:h%2?'A':'TXT',status:'NOERROR',filteringKnown:true,filtered:false})));
  s.begin(from,1);s.writeHot(1,b.checkpoint());
  f.setNow(from+WIDTH+L.latenessMs);
  s.finalize(from,QUALITY);
  const responses=s.evaluateBatch(from,items,{clock:()=>0});
  assert.equal(responses.processed,8);
  assert(responses.results.every(r=>r.behavior.trained));
  s.evaluate(from,{kind:'instance',id:'fixture'},{unresolved:false});
  s.acknowledge(from);
 }
 const tally=()=>s.db.prepare('SELECT count(*) n,sum(bytes) total,max(bytes) largest FROM behavior_slots').get();
 assert.equal(tally().n,384);
 assert(tally().total<=384*4096);
 assert(tally().largest<=4096);
 assert(fs.statSync(f.file).size<=L.databaseBytes);
 t.diagnostic(JSON.stringify({...tally(),coreBytes:fs.statSync(f.file).size}));
 assert.equal(p.inspect(SCOPE,friday).profile.volume.samples,1);
 assert.equal(p.inspect(SCOPE,friday+DAY).profile.volume.samples,1);
 assert.equal(s.db.isTransaction,false);
 f.setNow(f.at+29*DAY);
 assert.equal(p.inspect(SCOPE,friday).profile,null);
 s.prune();
 assert.equal(tally().n,368);
 for(let i=0;i<23;i++)s.prune();
 assert.equal(tally().n,0);
 assert.equal(p.keys.size,8);
});
test('failed opt-in schema transaction rolls back tables, version and owner',t=>{
 const f=fixture(t),s=f.store,owner=s.owner;
 s.db.exec('CREATE TABLE behavior_slots(dummy TEXT)');
 s.close({clean:true});
 assert.throws(()=>f.open({behavior:true}),/already exists/);
 const db=new DatabaseSync(f.file);
 try{
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,1);
  assert.equal(db.prepare('SELECT owner FROM state').get().owner,owner);
  assert.equal(db.prepare('PRAGMA table_info(behavior_scopes)').all().length,0);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 }finally{db.close();}
});
