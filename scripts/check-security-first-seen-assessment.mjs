import {createSecurityFirstSeenRuntime} from '../server/security-first-seen-runtime.js';
import {createSecurityRuntime} from '../server/security-core-runtime.js';
import {SecurityAlertStore} from '../server/security-alert-store.js';
import {validateFirstSeenDecisionEvidence} from '../server/security-first-seen-decisions.js';
import {createSecurityFirstSeenService} from '../server/security-first-seen-service.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {SecurityFirstSeenStore as Store} from '../server/security-first-seen-store.js';
const START=Date.UTC(2026,0,1),W=300000,ns={version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-novelty-assessment-')),file=path.join(dir,'security-first-seen.sqlite');let at=START+1,s;const f={dir,file,get s(){return s;},get at(){return at;},set:n=>at=n,open(extra={}){s?.close();return s=new Store({file,infoEnabled:true,instance:'fixture',owner:'fixture-owner',now:()=>at,...extra});},packet(values){const sequence=s.state().last_sequence+1,observations=values.map(value=>({namespace:ns,value,atMs:at,origin:'observed-query'}));return {sequence,mode:'live',observations,copies:{version:1,groups:observations.map((_,i)=>({indexes:[i],windows:[{fromMs:Math.floor(at/W)*W,count:1}]}))}};},seal(fromMs,expected=0){at=fromMs+W+120000;const state=s.state();return s.sealWindow({namespace:ns,expectedState:{generation:state.generation,lastSequence:state.last_sequence},candidate:{fromMs,toMs:fromMs+W,captureStartedAtMs:START+1,state:expected?'observed-copies':'captured-empty',readyForSeal:true,durable:false,completeTraffic:false,eligibleForAlert:false,admitted:expected,settled:expected,queries:expected,expected,confirmed:expected,unknown:0,excluded:0,generation:expected?state.generation:null,source:{fromMs,toMs:fromMs+W,coverage:'observed',collector:'ready',state:'observed',reason:'captured-window',provenance:{scope:'captured-passive-cursor-windows',completeTraffic:false,fromCaptureStart:true,retained:true,pending:false,loss:false,intervals:1,reason:null,closed:true}}}});}};f.open();t.after(()=>{s?.close();const actual=fs.realpathSync(dir),relative=path.relative(fs.realpathSync(os.tmpdir()),actual);assert(relative&&!path.isAbsolute(relative)&&relative.split(path.sep).length===1&&relative.startsWith('atlas-novelty-assessment-')&&!fs.lstatSync(dir).isSymbolicLink());fs.rmSync(actual,{recursive:true,force:true});});return f;}

const request=(f,key)=>{const s=f.s.state();return {key,expectedState:{generation:s.generation,lastSequence:s.last_sequence}};};
test('mature sealed evidence is stable and readonly; late firstMs, missing seal, generation and loss are explicit',async t=>{
 const f=fixture(t);for(let n=0;n<2016;n++)f.seal(START+W+n*W);const from=START+W+2016*W;f.set(from+150000);
 f.s.observeBatch(f.packet(['good.example','late.example']));
 const items=f.s.noveltyQueue.page().items,good=items.find(r=>r.value==='good.example').key,late=items.find(r=>r.value==='late.example').key;
 assert.equal(f.s.assessNovelty(request(f,good)).state,'window-not-recorded');
 const later=f.packet(['late.example']);later.observations[0].atMs=f.at-60000;f.s.observeBatch(later);
 assert.equal(f.s.assessNovelty(request(f,late)).state,'observation-superseded');
 f.seal(from,3);
 const before=fs.readFileSync(f.file),r=f.s.assessNovelty(request(f,good));assert.deepEqual(validateFirstSeenDecisionEvidence(r.evidence),r.evidence);assert.equal(r.state,'ready-for-info');assert.equal(r.readyForInfo,true);assert.equal(r.eligibleForAlert,false);assert.equal(r.alerts,false);assert.equal(r.firstEver,false);assert.equal(r.evidence.value,'good.example');assert.equal(r.evidence.observedWindows,2016);assert.equal(r.evidence.observationSequence,1);assert.equal(r.evidence.atSequence,2);assert.equal(r.evidence.baselineToMs,from);assert.equal(r.evidence.completeTraffic,false);assert.deepEqual(fs.readFileSync(f.file),before);assert.deepEqual(f.s.assessNovelty(request(f,good)).evidence,r.evidence);assert.equal(f.s.db.isTransaction,false);


 const select={after:null,expectedState:request(f,good).expectedState};
 assert.throws(()=>f.s.selectNovelty({...select,limit:500}),/invalid-selection/);
 let scans=0;
 assert.throws(()=>f.s.selectNovelty(select,{cancelled:()=>++scans===3}),/cancelled/);
 assert.equal(f.s.snapshot().novelty.rows,2);
 const selected=f.s.selectNovelty(select);
 assert.equal(selected.candidate.key,good);
 assert.equal(selected.candidate.revision,r.evidence.revision);
 assert.equal(selected.eligibleForAlert,false);
 const tail=selected.after?f.s.selectNovelty({...select,after:selected.after}):null;
 assert.equal(tail?.candidate??null,null);
 assert.equal(f.s.snapshot().novelty.rows,1);
 assert.equal(f.s.noveltyQueue.page().items[0].key,good);
 const input={...request(f,good),revision:r.evidence.revision};
 assert.throws(()=>f.s.prepareNovelty({...input,evidence:r.evidence}),/invalid-preparation/);
 assert.throws(()=>f.s.prepareNovelty({...input,revision:'a'.repeat(64)}),/preparation-conflict/);
 let checks=0;
 assert.throws(()=>f.s.prepareNovelty(input,{cancelled:()=>++checks===4}),/cancelled/);
 assert.equal(f.s.snapshot().decisions.rows,0);
 assert.equal(f.s.db.isTransaction,false);
 const rival=new DatabaseSync(f.file);
 try{
  rival.exec('BEGIN IMMEDIATE');
  assert.throws(()=>f.s.prepareNovelty(input),e=>(e.errcode&255)===5);
 }finally{if(rival.isTransaction)rival.exec('ROLLBACK');rival.close();}
 assert.equal(f.s.db.isTransaction,false);
 f.s.db.exec("CREATE TRIGGER reject_decision BEFORE UPDATE ON novelty_decision_state BEGIN SELECT RAISE(ABORT,'decision accounting fault');END");
 assert.throws(()=>f.s.prepareNovelty(input),/decision accounting fault/);
 assert.equal(f.s.decisions.get(r.evidence.id),null);
 f.s.db.exec('DROP TRIGGER reject_decision');
 const prepared=f.s.prepareNovelty(input);
 assert.equal(prepared.status,'prepared');
 assert.equal(prepared.duplicate,false);
 assert.equal(prepared.eligibleForAlert,false);
 assert.equal(f.s.prepareNovelty(input).duplicate,true);
 assert.deepEqual(f.s.decisions.get(prepared.id).evidence,r.evidence);
 f.s.observeBatch(f.packet(['good.example']));const refreshed=f.s.assessNovelty(request(f,good));assert.equal(refreshed.evidence.id,r.evidence.id);assert.notEqual(refreshed.evidence.revision,r.evidence.revision);

 assert.throws(()=>f.s.prepareNovelty(input),/preparation-conflict/);
 const retry={...request(f,good),revision:refreshed.evidence.revision};
 assert.equal(f.s.prepareNovelty(retry).evidenceRevision,r.evidence.revision);
 assert.equal(f.s.snapshot().decisions.rows,1);

 const offerInput={id:prepared.id,revision:prepared.evidenceRevision,expectedState:retry.expectedState};
 const frozen=f.s.noveltyOffer(offerInput);
 assert.deepEqual(frozen.evidence,r.evidence);
 assert.throws(()=>f.s.noveltyOffer({...offerInput,revision:refreshed.evidence.revision}),/offer-conflict/);
 let historicalReceipt;
 const destination=new SecurityAlertStore(path.join(f.dir,'security-alerts.sqlite'),'fixture',{now:()=>f.at});
 try{
  const receipt=destination.firstSeenInfo(frozen.evidence,1);
  historicalReceipt=receipt.receiptId;
  const {duplicate,...outcome}=destination.firstSeenInfo(frozen.evidence,1,{lookupOnly:true});
  assert(duplicate);
  assert.equal(receipt.receiptId,outcome.receiptId);
  assert.equal(f.s.unconfirmedInfo().identity,null);
  assert.throws(()=>f.s.unconfirmedInfo({after:{id:'bad',updated:0}}),/invalid-info-cursor/);
  const oldFile=path.join(f.dir,'restart.sqlite');
  fs.copyFileSync(f.file,oldFile);
  const restarted=new Store({file:oldFile,instance:'fixture',owner:'new-process',now:()=>f.at});
  try{
   const pending=restarted.unconfirmedInfo();
   assert.equal(pending.checked,1);
   assert.deepEqual(pending.identity,{eventId:frozen.id,fingerprint:frozen.evidence.revision});
   assert.equal(pending.generation,retry.expectedState.generation+1);
   assert.equal(pending.after,null);
   const request={identity:pending.identity,expectedState:{generation:pending.generation,lastSequence:pending.lastSequence},outcome};
   assert.throws(()=>restarted.commitInfoReceipt({id:frozen.id,revision:1,outcome}),/conflict/);
   assert.throws(()=>restarted.reconcileInfoReceipt({...request,outcome:{...outcome,epoch:2}}),/receipt/);
   assert.throws(()=>restarted.reconcileInfoReceipt({...request,expectedState:retry.expectedState}),/recovery-conflict/);
   assert.throws(()=>restarted.reconcileInfoReceipt({...request,identity:{...pending.identity,fingerprint:'0'.repeat(64)}}),/recovery-conflict/);
   let polls=0;
   assert.throws(()=>restarted.reconcileInfoReceipt(request,{cancelled:()=>++polls>1}),/cancelled/);
   assert.equal(restarted.snapshot().novelty.rows,1);
   assert.equal(restarted.decisions.get(frozen.id).status,'prepared');
   assert.equal(restarted.reconcileInfoReceipt({...request,outcome:null}).status,'unconfirmed');
   assert.equal(restarted.decisions.get(frozen.id).status,'prepared');
   assert.equal(restarted.reconcileInfoReceipt(request).duplicate,false);
   assert.equal(restarted.reconcileInfoReceipt(request).duplicate,true);
   assert.equal(restarted.snapshot().novelty.rows,0);
   assert.equal(restarted.unconfirmedInfo().identity,null);
   assert.equal(restarted.decisions.get(frozen.id).evidence.generation,r.evidence.generation);
   assert.equal(restarted.snapshot().context.generation,pending.generation);
   assert.equal(restarted.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }finally{restarted.close();}
  const ack={id:frozen.id,revision:frozen.revision,outcome};
  assert.throws(()=>f.s.commitInfoReceipt({...ack,outcome:{...outcome,receiptId:'a'.repeat(64)}}),/invalid-receipt/);
  assert.throws(()=>f.s.commitInfoReceipt({...ack,outcome:{...outcome,epoch:2}}),/invalid-receipt/);
  assert.equal(f.s.decisions.get(frozen.id).status,'prepared');
  let polls=0;
  assert.throws(()=>f.s.commitInfoReceipt(ack,{cancelled:()=>++polls>1}),/cancelled/);
  assert.equal(f.s.decisions.get(frozen.id).status,'prepared');
  assert.equal(f.s.snapshot().novelty.rows,1);
  const copy=path.join(f.dir,'ack.sqlite');
  fs.copyFileSync(f.file,copy);
  const recovered=new Store({file:copy,instance:'fixture',owner:'fixture-owner',now:()=>f.at});
  try{
   assert.equal(recovered.commitInfoReceipt(ack).status,'delivered');
   assert.equal(recovered.commitInfoReceipt(ack).duplicate,true);
   assert.equal(recovered.snapshot().novelty.rows,0);
   assert.equal(recovered.decisions.get(frozen.id).outcome.receiptId,receipt.receiptId);
   assert.equal(recovered.snapshot().lastSequence,retry.expectedState.lastSequence);
   assert.equal(recovered.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }finally{recovered.close();}
 }finally{destination.close();}
 // A fully committed destination plus a prepared source models loss between
 // the two SQLite commits. Reopen both under fresh owners after the live TTL.

 const dir=path.join(f.dir,'worker-recovery');
 fs.mkdirSync(dir);
 const file=path.join(dir,'security-first-seen.sqlite');
 fs.copyFileSync(f.file,file);
 fs.copyFileSync(path.join(f.dir,'security-alerts.sqlite'),path.join(dir,'security-alerts.sqlite'));
 const clock=()=>f.at+86400001;
 const collector={instance:'fixture',bufferedEvents:0,bufferedBytes:0,maxBufferedEvents:1000,
  maxBufferedBytes:4194304,lastFlushError:null,stopping:false};
 const store={pendingEvents:0},storageHealth={sample:()=>({state:'healthy'}),invalidate(){}};
 const opts={store,collector,now:clock,enabled:true,mode:'continuous'};
 const core=createSecurityRuntime({...opts,file:path.join(dir,'security-core.sqlite')});
 const owner=createSecurityFirstSeenRuntime({...opts,core,infoEnabled:true,kinds:['fqdn'],file});
 // Replace only the host pressure sampler. Both services use actual workers
 // and the temporary databases with the production RPC protocol.
 core.storageHealth=owner.storageHealth=storageHealth;
 try{
  const service=owner.capture.service,provider=core.capture.service;
  const opened=await service.status();
  assert(!opened.error,opened.error);
  assert(opened.result.context.generation>frozen.evidence.generation);
  assert.equal((await provider.coreState()).result.instance,'fixture');
  const pending=(await service.unconfirmedInfo({after:null})).result;
  assert.equal(pending.identity.eventId,frozen.id);
  assert.equal((await service.prune()).result.removedNovelty.expired,1);
  assert.equal((await service.status()).result.novelty.rows,0);
  assert.equal(owner.requestTick(),true);
  const started=performance.now();
  while(performance.now()-started<5000){
   await new Promise(resolve=>setTimeout(resolve,25));
   if(service.stats().inFlight||service.stats().queued)continue;
   const check=await service.unconfirmedInfo({after:null});
   if(check.result?.identity===null)break;
  }
  assert.equal((await service.unconfirmedInfo({after:null})).result.identity,null,JSON.stringify(owner.status()));
  const alerts=await provider.listAlerts({indicator:'first-seen'});
  assert.equal(alerts.result.items.length,1);
  assert.equal(alerts.result.items[0].lastEventId,frozen.id);
  assert.equal(alerts.result.items[0].count,1);
  assert.equal((await service.status()).result.novelty.expired,1);
 }finally{await owner.close();await core.close();}
 const disk=new DatabaseSync(file,{readOnly:true});
 try{
  const saved=disk.prepare('SELECT status,payload FROM novelty_decisions WHERE id=?').get(frozen.id);
  assert.equal(saved.status,'delivered');
  assert.equal(JSON.parse(saved.payload).outcome.receiptId,historicalReceipt);
  assert.equal(disk.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 }finally{disk.close();}
 f.s.db.exec('UPDATE novelty_state SET expired=1');
 assert.throws(()=>f.s.noveltyOffer(offerInput),/offer-conflict/);
 assert.throws(()=>f.s.prepareNovelty(retry),/preparation-conflict/);assert.equal(f.s.assessNovelty(request(f,good)).state,'delivery-history-incomplete');f.s.db.exec('UPDATE novelty_state SET expired=0');
 f.set(f.at+86400000);assert.equal(f.s.assessNovelty(request(f,good)).state,'ticket-expired');
 const old=request(f,good);f.s.noteGap(from,from+1);assert.throws(()=>f.s.assessNovelty(old),/assessment-conflict/);assert.equal(f.s.assessNovelty(request(f,good)).state,'ticket-interrupted');
 f.open({owner:'next-owner'});
 assert.equal(f.s.decisions.get(prepared.id).status,'prepared');
 const interrupted=f.s.selectNovelty({expectedState:request(f,good).expectedState,after:null});
 assert.equal(interrupted.candidate,null);
 assert.equal(interrupted.waiting,1);
 assert.equal(f.s.snapshot().novelty.rows,1);
 assert.throws(()=>f.s.prepareNovelty({...request(f,good),revision:r.evidence.revision}),/preparation-conflict/);
 assert.equal(f.s.db.prepare('PRAGMA foreign_key_check').all().length,0);
 const missing=f.s.unconfirmedInfo();
 const refusal={identity:missing.identity,expectedState:request(f,good).expectedState,outcome:null};
 f.set(frozen.evidence.toMs+29*86400000-1);
 assert.equal(f.s.reconcileInfoReceipt(refusal).status,'unconfirmed');
 f.set(f.at+1);
 assert.throws(()=>f.s.reconcileInfoReceipt(refusal,{cancelled:()=>true}),/cancelled/);
 assert.equal(f.s.decisions.get(frozen.id).status,'prepared');
 assert.equal(f.s.reconcileInfoReceipt(refusal).status,'invalidated');
 assert.equal(f.s.decisions.get(frozen.id).reason,'delivery-history-incomplete');
 assert.equal(f.s.unconfirmedInfo().identity,null);
 assert.equal(f.s.prune().removedNovelty.expired,1);
 assert.equal(f.s.snapshot().novelty.expired,1);
 assert.equal(f.s.snapshot().novelty.rows,0);
 assert.throws(()=>f.s.reconcileInfoReceipt(refusal),/recovery-conflict/);
});
test('input, stale CAS, pre/post read cancellation, unknown key and real BUSY release the reader',t=>{
 const f=fixture(t),key='a'.repeat(64),r=request(f,key);assert.equal(f.s.assessNovelty(r).state,'ticket-not-recorded');
 for(const bad of [{...r,extra:true},{...r,key:'bad'},{...r,expectedState:{generation:0,lastSequence:0}},{...r,expectedState:{...r.expectedState,other:true}}])assert.throws(()=>f.s.assessNovelty(bad),/invalid-assessment/);
 assert.throws(()=>f.s.assessNovelty({...r,expectedState:{...r.expectedState,lastSequence:1}}),/assessment-conflict/);
 assert.throws(()=>f.s.assessNovelty(r,{cancelled:()=>true}),/cancelled/);let checks=0;assert.throws(()=>f.s.assessNovelty(r,{cancelled:()=>++checks>1}),/cancelled/);assert.equal(f.s.db.isTransaction,false);
 const writer=new DatabaseSync(f.file);try{writer.exec('BEGIN EXCLUSIVE');assert.throws(()=>f.s.assessNovelty(r),e=>(e.errcode&255)===5);}finally{writer.exec('ROLLBACK');writer.close();}assert.equal(f.s.db.isTransaction,false);
});

test('admission hint does not replace the required continuity proof after sealing',t=>{
 const f=fixture(t);for(let n=0;n<2015;n++)f.seal(START+W+n*W);const from=START+W+2016*W;f.set(from+150000);f.s.observeBatch(f.packet(['gap.example']));const key=f.s.noveltyQueue.page().items[0].key;f.seal(from,1);const result=f.s.assessNovelty(request(f,key));assert.equal(result.state,'baseline-warming-up');assert.equal(result.readyForInfo,false);assert.equal(result.evidence,null);
});
test('private worker supports assessment with OFF, malformed and pre-cancelled contracts',async t=>{
 const f=fixture(t),key='a'.repeat(64);f.s.close();
 const offFile=path.join(f.dir,'off.sqlite'),off=createSecurityFirstSeenService({file:offFile,instance:'fixture',enabled:false,mode:'continuous',available:()=>true,now:()=>f.at});try{assert((await off.assessNovelty({key,expectedState:{generation:1,lastSequence:0}})).error);assert(!fs.existsSync(offFile));}finally{await off.close();}
 const service=createSecurityFirstSeenService({file:f.file,instance:'fixture',enabled:true,mode:'continuous',available:()=>true,now:()=>f.at});try{const status=(await service.status()).result,r={key,expectedState:{generation:status.context.generation,lastSequence:status.lastSequence}};assert.equal((await service.assessNovelty(r)).result.state,'ticket-not-recorded');assert.equal((await service.assessNovelty({...r,extra:true})).error,'security-first-seen-invalid-assessment');const controller=new AbortController();controller.abort();assert.equal((await service.assessNovelty(r,{signal:controller.signal})).outcome,'not-started');
 const page=await service.selectNovelty({after:null,expectedState:r.expectedState});
 assert.equal(page.result.checked,0);
 assert.equal(page.result.candidate,null);
 const input={...r,revision:'b'.repeat(64)};
 assert.equal((await service.prepareNovelty(input,{signal:controller.signal})).outcome,'not-started');
 assert.equal((await service.prepareNovelty({...input,extra:true})).error,'security-first-seen-invalid-preparation');
 assert.equal((await service.prepareNovelty(input)).error,'security-first-seen-preparation-conflict');
 assert.equal((await service.status()).result.decisions.rows,0);
 assert.equal((await service.status()).result.entries,0);}finally{await service.close();assert.equal(service.stats().workerAlive,false);}
});
