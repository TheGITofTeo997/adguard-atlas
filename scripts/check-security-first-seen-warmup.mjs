import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {SecurityFirstSeenStore} from '../server/security-first-seen-store.js';
import {createSecurityFirstSeenService} from '../server/security-first-seen-service.js';
import {FIRST_SEEN_WINDOW_LIMITS as L,FIRST_SEEN_WARMUP_POLICY as P} from '../server/security-first-seen-windows.js';

const START=Date.UTC(2026,0,1),FIRST=START+L.widthMs;
const namespace=(kind='fqdn',extra={})=>({version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind,includePrivate:false,pslSha256:null,ruleVersion:1,...extra});
function fixture(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-first-warmup-')),file=path.join(dir,'security-first-seen.sqlite');let at=START+1,store;
 const f={file,dir,get s(){return store;},get at(){return at;},set:n=>at=n,
  open(extra={}){store?.close();return store=new SecurityFirstSeenStore({file,instance:'fixture',owner:'fixture-owner',now:()=>at,...options,...extra});},
  state(){const s=store.state();return {generation:s.generation,lastSequence:s.last_sequence};},
  request(fromMs,ns=namespace()){return {namespace:ns,fromMs,expectedState:f.state()};},
  seal(fromMs,ns=namespace()){
   at=Math.max(at,fromMs+L.widthMs+L.latenessMs);
   const candidate={fromMs,toMs:fromMs+L.widthMs,state:'captured-empty',readyForSeal:true,durable:false,completeTraffic:false,eligibleForAlert:false,admitted:0,settled:0,queries:0,expected:0,confirmed:0,unknown:0,excluded:0,generation:null,captureStartedAtMs:START+1,source:{fromMs,toMs:fromMs+L.widthMs,coverage:'observed',collector:'ready',state:'observed',reason:'captured-window',provenance:{scope:'captured-passive-cursor-windows',completeTraffic:false,fromCaptureStart:true,retained:true,pending:false,loss:false,intervals:1,reason:null,closed:true}}};
   return store.sealWindow({namespace:ns,expectedState:f.state(),candidate});
  },
  fill(count,ns=namespace(),fromMs=FIRST){for(let i=0;i<count;i++)f.seal(fromMs+i*L.widthMs,ns);return fromMs+(count-1)*L.widthMs;}
 };
 f.open();t.after(()=>{
  store?.close();const root=fs.realpathSync(os.tmpdir()),actual=fs.realpathSync(dir),relative=path.relative(root,actual);
  assert(relative&&!path.isAbsolute(relative)&&relative.split(path.sep).length===1&&relative.startsWith('atlas-first-warmup-'));
  assert(fs.lstatSync(dir).isDirectory()&&!fs.lstatSync(dir).isSymbolicLink());fs.rmSync(actual,{recursive:true,force:true});
 });return f;
}
const read=(f,from,ns)=>f.s.windowWarmup(f.request(from,ns));

test('seven days must precede the candidate; empty captured instance windows mature without inventing queries',t=>{
 const f=fixture(t),last=f.fill(P.requiredWindows);
 const before=read(f,last);assert.equal(before.state,'warming-up');assert.equal(before.observedWindows,2015);assert.equal(before.baselineReady,false);
 f.seal(last+L.widthMs);const after=read(f,last+L.widthMs);
 assert.equal(after.state,'ready-passive-baseline');assert.equal(after.observedWindows,2016);assert.equal(after.baselineFromMs,FIRST);assert.equal(after.baselineToMs,last+L.widthMs);
 assert.equal(after.requiredMs,7*86400000);assert.equal(after.baselineReady,true);assert.equal(after.completeTraffic,false);assert.equal(after.firstEver,false);assert.equal(after.eligibleForAlert,false);assert.equal(after.alerts,false);
 assert.equal(f.s.snapshot().entries,0);assert.equal(f.s.snapshot().lastSequence,0);assert.equal(f.s.receipt(),null);
 // Physical pruning of old seals does not erase their bounded continuity summary.
 f.s.prune();assert.equal(read(f,last+L.widthMs).baselineReady,true);
 assert.equal(f.s.db.isTransaction,false);
});

test('logical retention clips the baseline even before maintenance and seven-day storage cannot prove seven prior days plus the target',t=>{
 const f=fixture(t,{retentionDays:7}),last=f.fill(P.requiredWindows+1);
 const result=read(f,last);assert.equal(result.baselineReady,false);assert.equal(result.state,'warming-up');assert(result.observedWindows<2016);assert(result.baselineFromMs>FIRST);
 const before=JSON.stringify(result);f.s.prune();assert.equal(JSON.stringify(read(f,last)),before);
});

test('a hole resets continuity and known gap invalidates prior baseline without deleting positive evidence',t=>{
 const f=fixture(t),last=f.fill(P.requiredWindows+1);assert(read(f,last).baselineReady);
 f.seal(last+2*L.widthMs);assert.equal(read(f,last+2*L.widthMs).observedWindows,0);assert.equal(read(f,last).state,'not-retained');
 // A late seal of the missing previous window must not rewind the newer streak.
 f.seal(last+L.widthMs);assert.equal(read(f,last+L.widthMs).state,'outside-continuity');
 const request=f.request(last+2*L.widthMs);f.s.noteGap(last,last+1);
 assert.throws(()=>f.s.windowWarmup(request),/warmup-conflict/);
 const interrupted=read(f,last+2*L.widthMs);assert.equal(interrupted.state,'interrupted');assert.equal(interrupted.baselineReady,false);
});

test('restart fences the old writer and never inherits an eligible baseline from the old generation',t=>{
 const f=fixture(t),last=f.fill(P.requiredWindows+1),request=f.request(last),old=f.s;
 const next=new SecurityFirstSeenStore({file:f.file,instance:'fixture',now:()=>f.at,owner:'replacement'});
 try{
  assert.throws(()=>old.windowWarmup(request),/stale-writer/);
  assert.throws(()=>next.windowWarmup(request),/warmup-conflict/);
  const state=next.state(),result=next.windowWarmup({...request,expectedState:{generation:state.generation,lastSequence:state.last_sequence}});
  assert.equal(result.state,'interrupted');assert.equal(result.baselineReady,false);assert.equal(next.db.isTransaction,false);
 }finally{next.close();}
});

test('kind, scope revision, PSL version and private-suffix policy have independent warmup histories',t=>{
 const f=fixture(t),last=f.fill(P.requiredWindows+1);assert(read(f,last).baselineReady);
 const variants=[namespace('country'),namespace('fqdn',{scope:{kind:'client',id:'192.0.2.1'}}),namespace('fqdn',{scope:{kind:'segment',id:'lab',revision:1}}),namespace('fqdn',{scope:{kind:'segment',id:'lab',revision:2}}),namespace('registrable-domain',{pslSha256:'a'.repeat(64)}),namespace('registrable-domain',{pslSha256:'b'.repeat(64)}),namespace('registrable-domain',{pslSha256:'a'.repeat(64),includePrivate:true})];
 for(const ns of variants){const result=read(f,last,ns);assert.equal(result.state,'not-recorded');assert.equal(result.observedWindows,0);assert.equal(result.baselineReady,false);}
 f.seal(last,namespace('country'));assert.equal(read(f,last,namespace('country')).observedWindows,0);
});

test('missing, future and expired seals are unknown rather than a zero-observation baseline',t=>{
 const f=fixture(t);assert.equal(read(f,FIRST).state,'not-recorded');f.seal(FIRST);
 assert.equal(read(f,FIRST+L.widthMs).state,'not-recorded');f.set(f.at+2*L.widthMs+1);
 assert.equal(read(f,FIRST).state,'not-retained');assert.equal(read(f,FIRST).baselineReady,false);
});

test('invalid input, foreign namespace and stale sequence fail before returning proof; reader always releases on errors/cancel',t=>{
 const f=fixture(t);f.seal(FIRST);const request=f.request(FIRST);
 for(const bad of [{...request,minimumMs:0},{...request,fromMs:FIRST+1},{...request,expectedState:{...request.expectedState,lastSequence:-1}},{...request,expectedState:{...request.expectedState,generation:0}},{...request,expectedState:{...request.expectedState,extra:true}}])assert.throws(()=>f.s.windowWarmup(bad),/invalid-warmup/);
 assert.throws(()=>f.s.windowWarmup({...request,namespace:{...namespace(),instance:'other'}}),/invalid-input/);
 assert.throws(()=>f.s.windowWarmup({...request,expectedState:{...request.expectedState,lastSequence:1}}),/warmup-conflict/);
 assert.throws(()=>f.s.windowWarmup(request,{cancelled:()=>true}),/cancelled/);assert.equal(f.s.db.isTransaction,false);
 let checks=0;assert.throws(()=>f.s.windowWarmup(request,{cancelled:()=>++checks>1}),/cancelled/);assert.equal(f.s.db.isTransaction,false);
 const lock=new DatabaseSync(f.file);try{lock.exec('BEGIN EXCLUSIVE');assert.throws(()=>f.s.windowWarmup(request),e=>(e.errcode&255)===5);assert.equal(f.s.db.isTransaction,false);}finally{lock.exec('ROLLBACK');lock.close();}
 assert.equal(read(f,FIRST).state,'warming-up');
});

test('a short read does not mutate accounting, last clock, receipt or database and leaves no lock for the next writer',t=>{
 const f=fixture(t);f.seal(FIRST);const before=fs.readFileSync(f.file),state=f.s.state();
 read(f,FIRST);assert.deepEqual(f.s.state(),state);assert.deepEqual(fs.readFileSync(f.file),before);assert.equal(f.s.db.isTransaction,false);
 const other=new DatabaseSync(f.file);try{other.exec('BEGIN IMMEDIATE');other.exec('ROLLBACK');}finally{other.close();}
 for(const [sql,params]of [
  ['SELECT payload FROM window_streaks WHERE namespace=?',['a'.repeat(64)]],
  ['SELECT payload FROM window_seals WHERE namespace=? AND from_ms=?',['a'.repeat(64),FIRST]],
  ['SELECT payload FROM namespaces WHERE key=?',['a'.repeat(64)]],
  ['SELECT * FROM state WHERE id=1',[]]
 ]){const plan=f.s.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params);assert(plan.every(row=>!row.detail.includes('SCAN')));assert(plan.some(row=>row.detail.includes('SEARCH')));}
});

test('concurrent SQLite writer can reserve while reading, then commits immediately after the short snapshot releases',t=>{
 const f=fixture(t);f.seal(FIRST);const writer=new DatabaseSync(f.file);writer.exec('PRAGMA busy_timeout=0');let checks=0;
 try{
  const result=f.s.windowWarmup(f.request(FIRST),{cancelled:()=>{
   if(++checks===2){writer.exec('BEGIN IMMEDIATE');writer.exec('UPDATE state SET last_clock=last_clock WHERE id=1');assert.throws(()=>writer.exec('COMMIT'),e=>(e.errcode&255)===5);}
   return false;
  }});
  assert.equal(result.state,'warming-up');assert.equal(f.s.db.isTransaction,false);writer.exec('COMMIT');assert.equal(writer.isTransaction,false);
 }finally{if(writer.isTransaction)writer.exec('ROLLBACK');writer.close();}
});

test('retained positive records and first-recorded receipts alone never prove a baseline or absence',t=>{
 const f=fixture(t);f.set(FIRST+1000);
 const result=f.s.observeBatch({sequence:1,mode:'live',observations:[{namespace:namespace(),value:'new.example',atMs:f.at,origin:'observed-query'}]});
 assert.equal(result.firstRecorded,1);assert.equal(read(f,FIRST).baselineReady,false);assert.equal(read(f,FIRST).state,'not-recorded');assert.equal(f.s.get(namespace(),'new.example').state,'known');
});

test('private worker read preserves OFF and cancellation contracts; malformed request does not kill the worker',async t=>{
 const f=fixture(t);f.seal(FIRST);const request=f.request(FIRST);f.s.close();
 const offFile=path.join(f.dir,'off.sqlite'),off=createSecurityFirstSeenService({file:offFile,instance:'fixture',enabled:false,mode:'continuous',available:()=>true,now:()=>f.at});
 try{assert((await off.windowWarmup(request)).error);assert(!fs.existsSync(offFile));}finally{await off.close();}
 const service=createSecurityFirstSeenService({file:f.file,instance:'fixture',enabled:true,mode:'continuous',available:()=>true,now:()=>f.at});
 try{
  const status=(await service.status()).result;request.expectedState={generation:status.context.generation,lastSequence:status.lastSequence};
  const before=await service.windowWarmup(request);assert.equal(before.result.state,'interrupted');assert.equal(before.result.baselineReady,false);
  assert.equal((await service.windowWarmup({...request,extra:true})).error,'security-first-seen-invalid-warmup');
  const writer=new DatabaseSync(f.file);try{writer.exec('BEGIN EXCLUSIVE');assert.equal((await service.windowWarmup(request)).error,'security-first-seen-sqlite-busy');}finally{writer.exec('ROLLBACK');writer.close();}
  const abort=new AbortController();abort.abort();assert.equal((await service.windowWarmup(request,{signal:abort.signal})).outcome,'not-started');
  assert.equal((await service.status()).result.lastSequence,0);assert.equal((await service.status()).result.entries,0);
 }finally{await service.close();assert.equal(service.stats().workerAlive,false);}
});
