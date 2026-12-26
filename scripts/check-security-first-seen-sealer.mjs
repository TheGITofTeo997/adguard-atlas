import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createSecurityRuntime} from '../server/security-core-runtime.js';
import {AnalyticsStore} from '../server/analytics-store.js';import {StorageHealth} from '../server/storage-health.js';import {SecurityFirstSeenRuntime} from '../server/security-first-seen-runtime.js';import {SecurityFirstSeenStore} from '../server/security-first-seen-store.js';import {FirstSeenSealCatalog,FIRST_SEEN_SEALER_LIMITS as L} from '../server/security-first-seen-sealer.js';
const START=Date.UTC(2026,11,19,12),FROM=START+300000,TO=FROM+300000;
const ns=(kind='fqdn',scope={kind:'instance',id:'fixture'})=>({version:1,instance:'fixture',scope,kind,includePrivate:false,pslSha256:null,ruleVersion:1});
function fixture(t,options={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-first-sealer-')),analyticsFile=path.join(dir,'analytics.sqlite'),file=path.join(dir,'security-first-seen.sqlite'),store=new AnalyticsStore(analyticsFile),health=new StorageHealth(analyticsFile,64*1024**2,0),collector={instance:'fixture',bufferedEvents:0,bufferedBytes:0,maxBufferedEvents:1000,maxBufferedBytes:4194304,lastFlushError:null,stopping:false,continuousThrough:START+1,liveWindowMs:30000};let at=START+1;store.storageHealth=health;const runtime=new SecurityFirstSeenRuntime({store,collector,file,storageHealth:health,now:()=>at,kinds:['fqdn'],...options});const f={dir,file,store,health,collector,runtime,get at(){return at;},set(n){at=n;collector.continuousThrough=n;},cover(from=FROM,to=TO){store.commitPage('fixture',[],{newScan:true,scan:null,coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from,to},lastSuccess:at,gaps:[]});},ready(from=FROM){f.set(from+420000);f.cover(from,from+300000);},async queries(count=1,{lookups=[],clients=false}={}){f.set(FROM+1000);store.commitPage('fixture',Array.from({length:count},(_,i)=>({timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:clients?'192.0.2.'+(i+1):'192.0.2.1',domain:'query'+i+'.example',type:'A',status:'NOERROR',filteringKnown:true,filtered:false,answer:lookups.map(r=>r.ip)})),{newScan:true,scan:null,coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:FROM,to:at},lastSuccess:at,gaps:[]});store.completeBatch(store.pending(256).map(({id})=>({id,lookups})));await runtime.capture.flush();}};
 t.after(async()=>{await runtime.close();store.close();const root=fs.realpathSync(os.tmpdir()),actual=fs.realpathSync(dir),relative=path.relative(root,actual);assert(relative&&!path.isAbsolute(relative)&&relative.split(path.sep).length===1&&relative.startsWith('atlas-first-sealer-'));assert(!fs.lstatSync(dir).isSymbolicLink());fs.rmSync(actual,{recursive:true,force:true});});return f;}

test('startup and unknown collector coverage never start a sealer worker or create a registry',async t=>{const f=fixture(t);assert.equal((await f.runtime.runOnce()).state,'not-due');f.set(TO+120000);await f.runtime.runOnce();assert(!fs.existsSync(f.file));assert.equal(f.runtime.capture.service.stats().starts,0);assert.equal(f.runtime.status().sealing.sealed,0);});
test('existing tick automatically seals an attested empty instance without positive observations or replay',async t=>{const f=fixture(t);f.ready();let writes=0;const seal=f.runtime.capture.service.sealWindow;f.runtime.capture.service.sealWindow=(...args)=>{writes++;return seal(...args);};assert.equal((await f.runtime.runOnce()).state,'sealed');let s=(await f.runtime.capture.service.status()).result;assert.equal(s.sealRows,1);assert.equal(s.streakRows,1);assert.equal(s.entries,0);assert.equal(s.copyRows,0);assert.equal(s.lastSequence,0);assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.record.windows,1);f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,1);assert.equal(f.runtime.status().eligibleForAlert,false);});
test('actual live admissions and ACKs seal domain and known country exclusions independently',async t=>{const f=fixture(t,{kinds:['fqdn','country']});await f.queries();f.ready();assert.equal((await f.runtime.runOnce()).state,'sealed');const s=(await f.runtime.capture.service.status()).result;assert.equal(s.sealRows,2);assert.equal(s.copyRows,1);assert.equal(s.lastSequence,1);assert.equal((await f.runtime.capture.service.windowSeal(ns(),FROM)).result.record.expected,1);assert.equal((await f.runtime.capture.service.windowSeal(ns('country'),FROM)).result.record.state,'captured-exclusions');});
test('partial GeoIP refuses country closure while the fully represented FQDN still seals',async t=>{const f=fixture(t,{kinds:['fqdn','country']});await f.queries(1,{lookups:[{ip:'1.1.1.1',destination:{countryCode:'FR',geoSource:'Fixture'}},{ip:'8.8.8.8',destination:{}}]});f.ready();await f.runtime.runOnce();assert.equal((await f.runtime.capture.service.status()).result.sealRows,1);assert.equal((await f.runtime.capture.service.windowSeal(ns('country'),FROM)).result.state,'not-recorded');assert.equal(f.runtime.sealer.stats().refused,1);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);});
test('M0 or Core pressure defers sealing before dispatch without losing the candidate',async t=>{const core={controller:{running:null,scheduled:false},capture:{running:null,scheduled:false,stopping:false,queue:[],lossRange:null,service:{stats:()=>({inFlight:0,queued:0,workerAlive:false})}}},f=fixture(t,{core});f.ready();f.store.pendingEvents=1;await f.runtime.runOnce();assert(!fs.existsSync(f.file));f.store.pendingEvents=0;core.controller.running=Promise.resolve();f.set(f.at+1000);await f.runtime.runOnce();assert(!fs.existsSync(f.file));core.controller.running=null;f.set(f.at+1000);assert.equal((await f.runtime.runOnce()).state,'sealed');});
test('pressure after the status read prevents the subsequent seal and retries only undispatched work',async t=>{const f=fixture(t);f.ready();const status=f.runtime.capture.service.status,seal=f.runtime.capture.service.sealWindow;let writes=0;f.runtime.capture.service.status=async(...args)=>{const r=await status(...args);f.store.pendingEvents=1;return r;};f.runtime.capture.service.sealWindow=(...args)=>{writes++;return seal(...args);};await f.runtime.runOnce();assert.equal(writes,0);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);f.runtime.capture.service.status=status;f.store.pendingEvents=0;f.set(f.at+1000);assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal(writes,1);});
test('lost committed response fences automatic work; explicit recovery invalidates the stored generation',async t=>{const f=fixture(t);f.ready();const seal=f.runtime.capture.service.sealWindow;let writes=0;f.runtime.capture.service.sealWindow=async(...args)=>{writes++;await seal(...args);return {error:'security-first-seen-worker-timeout',outcome:'unknown'};};assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,1);assert.equal((await f.runtime.capture.service.windowSeal(ns(),FROM)).result.record.expected,0);f.runtime.capture.service.sealWindow=seal;const preview=(await f.runtime.inspect()).result;assert((await f.runtime.reconcile(preview.revision)).result.reconciled);assert.equal((await f.runtime.capture.service.windowSeal(ns(),FROM)).result.state,'interrupted');assert.equal(f.runtime.status().eligibleForAlert,false);});
test('collector loss during a committed seal makes the proof unconsumable until explicit gap recovery',async t=>{const f=fixture(t);f.ready();const seal=f.runtime.capture.service.sealWindow;f.runtime.capture.service.sealWindow=async(...args)=>{const result=await seal(...args);f.runtime.capture.quality.observe({bindingValid:true,metadata:[{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:FROM,to:TO},lastSuccess:f.at,gaps:[{from:FROM+1,to:FROM+2}]}]});return result;};assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert.equal(f.runtime.sealer.stats().sealed,0);assert.equal(f.runtime.capture.buffer.stats().lossRange.fromMs,FROM);const preview=(await f.runtime.inspect()).result;assert((await f.runtime.reconcile(preview.revision)).result.reconciled);assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.state,'interrupted');});
test('benign primary work after a valid commit does not invent a collector loss or corrupt the seal',async t=>{const f=fixture(t);f.ready();const seal=f.runtime.capture.service.sealWindow;f.runtime.capture.service.sealWindow=async(...args)=>{const result=await seal(...args);f.collector.inFlight=true;return result;};assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);assert.equal(f.runtime.sealer.stats().sealed,1);f.collector.inFlight=false;});
test('malformed startup status refuses any seal dispatch and requires recovery',async t=>{const f=fixture(t);f.ready();const status=f.runtime.capture.service.status;let writes=0;f.runtime.capture.service.status=async(...args)=>{const r=await status(...args);r.result.schemaVersion=999;return r;};f.runtime.capture.service.sealWindow=async()=>{writes++;throw Error('must not dispatch');};assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert.equal(writes,0);f.runtime.capture.service.status=status;});
test('existing registry restart cannot relabel a pre-bootstrap empty window as continuous coverage',async t=>{const f=fixture(t),s=new SecurityFirstSeenStore({file:f.file,instance:'fixture',owner:'old-fixture',now:()=>START});s.close();f.ready();await f.runtime.runOnce();assert.equal((await f.runtime.capture.service.status()).result.sealRows,0);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);assert(f.runtime.sealer.stats().refused>0);const next=TO+300000;f.ready(next);assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.record.windows,1);});
test('per-turn limits bound seal RPCs and preserve scoped progress across later ticks',async t=>{const f=fixture(t,{scopes:['instance','client']});await f.queries(5,{clients:true});f.ready();let writes=0,statusReads=0;const seal=f.runtime.capture.service.sealWindow,status=f.runtime.capture.service.status;f.runtime.capture.service.sealWindow=(...args)=>{writes++;return seal(...args);};f.runtime.capture.service.status=(...args)=>{statusReads++;return status(...args);};await f.runtime.runOnce();assert.equal(writes,L.seals);assert.equal(statusReads,1);f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,6);assert.equal(statusReads,2);f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,6);assert.equal(f.runtime.sealer.stats().attempts,6);});
test('catalog count/bytes are bounded, snapshots cannot be changed through caller payloads, and expired scopes are released',()=>{let at=START;const instance='x'.repeat(128),c=new FirstSeenSealCatalog({instance,now:()=>at});for(let i=0;i<1000;i++)c.register({...ns('fqdn',{kind:'client',id:'10.0.'+Math.floor(i/256)+'.'+i%256}),instance},at);assert(c.stats().refused>0);assert(c.stats().namespaces<=L.namespaces);assert(c.stats().accountedBytes<=L.catalogBytes);at+=1200000;assert.equal(c.stats().namespaces,0);assert.equal(c.stats().accountedBytes,0);const n=ns();const other=new FirstSeenSealCatalog({instance:'fixture',now:()=>at});other.register(n,at,{fixed:true});n.scope.id='changed';assert.equal(other.entries().next().value.config.scope.id,'fixture');});
test('candidate scans have a per-turn bound and do not read raw history or start workers without source proof',async t=>{const f=fixture(t,{scopes:['instance','client']});for(let i=0;i<768;i++)f.runtime.capture.catalog.register(ns('fqdn',{kind:'client',id:'10.0.'+Math.floor(i/256)+'.'+i%256}),START+1);f.set(TO+120000);f.store.pending=()=>{throw Error('forbidden raw history');};const before=f.runtime.sealer.stats().checks;await f.runtime.runOnce();assert(f.runtime.sealer.stats().checks-before<=L.checks);assert.equal(f.runtime.capture.service.stats().starts,0);assert(!fs.existsSync(f.file));});

test('not-started seal retries only the undispatched request and never consumes the proof prematurely',async t=>{const f=fixture(t);f.ready();const seal=f.runtime.capture.service.sealWindow;let calls=0;f.runtime.capture.service.sealWindow=(...args)=>++calls===1?Promise.resolve({error:'security-first-seen-worker-busy',outcome:'not-started'}):seal(...args);await f.runtime.runOnce();assert.equal(f.runtime.sealer.stats().sealed,0);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);f.set(f.at+1000);assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal(calls,2);assert.equal((await f.runtime.capture.service.status()).result.sealRows,1);});
test('known loss before seal dispatch defers to the existing gap path without requiring an uncertain-write recovery',async t=>{const f=fixture(t);f.ready();const status=f.runtime.capture.service.status;let writes=0;f.runtime.capture.service.status=async(...args)=>{const r=await status(...args);f.runtime.capture.dropAdmissions({from:FROM,to:FROM+1,count:1});return r;};f.runtime.capture.service.sealWindow=async()=>{writes++;throw Error('must not dispatch');};await f.runtime.runOnce();assert.equal(writes,0);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);assert(f.runtime.capture.buffer.stats().gapPending);f.runtime.capture.service.status=status;f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,0);assert.equal(f.runtime.capture.buffer.stats().gapPending,false);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);});
test('altered seal ACKs cannot be counted or automatically replayed even after a valid commit',async t=>{for(const field of ['version','source','expected','fingerprint','duplicate']){const f=fixture(t);f.ready();const seal=f.runtime.capture.service.sealWindow;let calls=0;f.runtime.capture.service.sealWindow=async(...args)=>{calls++;const r=await seal(...args);if(field==='duplicate')r.result.duplicate=true;else r.result.record[field]=field==='source'?'fabricated':field==='fingerprint'?'0'.repeat(64):999;return r;};assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert.equal(f.runtime.sealer.stats().sealed,0);f.set(f.at+1000);await f.runtime.runOnce();assert.equal(calls,1);}});
test('real seal worker timeout before or after COMMIT fences the owner and preserves atomic durable recovery',async t=>{for(const phase of ['before','after']){const f=fixture(t,{deadlineMs:500,workerUrl:new URL('./security-first-seen-seal-worker.mjs',import.meta.url)});fs.writeFileSync(f.file+'.seal-phase',phase);f.ready();let writes=0;const seal=f.runtime.capture.service.sealWindow;f.runtime.capture.service.sealWindow=(...args)=>{writes++;return seal(...args);};assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert.equal(fs.readFileSync(f.file+'.entered','utf8'),phase);for(let n=0;n<100&&f.runtime.capture.service.stats().workerAlive;n++)await new Promise(r=>setTimeout(r,10));assert.equal(f.runtime.capture.service.stats().workerAlive,false);f.set(f.at+1000);await f.runtime.runOnce();assert.equal(writes,1);fs.writeFileSync(f.file+'.seal-phase','healthy');const preview=(await f.runtime.inspect()).result;assert(preview.canReconcile);assert((await f.runtime.reconcile(preview.revision)).result.reconciled);assert.equal((await f.runtime.capture.service.status()).result.sealRows,phase==='after'?1:0);assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.state,phase==='after'?'interrupted':'not-recorded');assert.equal(f.runtime.status().eligibleForAlert,false);}});
test('abort before dispatch creates no worker and close prevents any later sealer action',async t=>{const f=fixture(t);f.ready();const abort=new AbortController();abort.abort();assert.equal((await f.runtime.sealer.run({signal:abort.signal})).state,'deferred');assert(!fs.existsSync(f.file));await f.runtime.close();assert.equal((await f.runtime.sealer.run()).state,'deferred');assert.equal(f.runtime.capture.catalog.stats().namespaces,0);});

test('real Core ingestion settles before bounded seal work on the existing callback and tick',async t=>{const f=fixture(t),core=createSecurityRuntime({enabled:true,mode:'continuous',store:f.store,collector:f.collector,file:path.join(f.dir,'security-core.sqlite'),storageHealth:f.health,now:()=>f.at});try{f.runtime.core=core;core.controller.onSettled=()=>f.runtime.requestTick();await f.queries();await core.capture.idle();assert.equal(core.capture.stats().accepted,1);f.set(FROM+61000);await core.controller.runOnce();for(let n=0;n<100&&(!f.runtime.status().last||f.runtime.capture.service.stats().inFlight||f.runtime.capture.buffer.stats().running);n++)await new Promise(r=>setTimeout(r,10));assert.equal(f.runtime.status().last?.state,'flushed');f.ready();assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.record.windows,1);assert.equal(f.store.pendingEvents,0);assert.equal(f.runtime.status().eligibleForAlert,false);}finally{await core.close();}});

test('each seal RPC invalidates parent quota cache before the next dispatch',async t=>{const f=fixture(t,{kinds:['fqdn','country']});f.ready();const seal=f.runtime.capture.service.sealWindow;let calls=0;f.runtime.capture.service.sealWindow=async(...args)=>{calls++;const r=await seal(...args);f.health.quotaBytes=1024;return r;};try{await f.runtime.runOnce();assert.equal(calls,1);assert.equal(f.runtime.sealer.stats().sealed,1);assert.equal(f.runtime.allowed(),false);}finally{f.health.quotaBytes=64*1024**2;f.health.invalidate();}});

test('a collector gap reported after closure interrupts prior durable streaks even outside RAM retention',async t=>{const f=fixture(t);for(let n=0;n<5;n++){f.ready(FROM+n*300000);assert.equal((await f.runtime.runOnce()).state,'sealed');}assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.record.windows,5);assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.state,'retained-passive-streak');f.set(f.at+1000);f.runtime.capture.observeCoverage({admissions:0,metadata:[{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:f.at-1000,to:f.at},lastSuccess:f.at,gaps:[{from:FROM+1,to:FROM+2}]}]});await f.runtime.runOnce();assert.equal((await f.runtime.capture.service.windowStreak(ns())).result.state,'interrupted');assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);});

test('repeated historical collector gaps are deduplicated and pre-capture gaps never poison new coverage',async t=>{const f=fixture(t);f.ready();await f.runtime.runOnce();const c=f.runtime.capture,metadata=[{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:FROM,to:TO},lastSuccess:f.at,gaps:[{from:FROM+1,to:FROM+2}]}];c.observeCoverage({admissions:0,metadata});f.set(f.at+1000);await f.runtime.runOnce();const generation=(await c.service.status()).result.context.generation;assert(generation>1);f.set(f.at+61000);metadata[0].lastSuccess=f.at;c.observeCoverage({admissions:0,metadata});await f.runtime.runOnce();assert.equal((await c.service.status()).result.context.generation,generation);const g=fixture(t);g.ready();g.runtime.capture.observeCoverage({admissions:0,metadata:[{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:FROM,to:TO},lastSuccess:g.at,gaps:[{from:START-100,to:START}]}]});assert.equal((await g.runtime.runOnce()).state,'sealed');assert.equal(g.runtime.capture.stats().sourceLossRange,null);});

test('an older unattested collector window cannot starve the next fully observed window behind a large catalog',async t=>{const f=fixture(t,{scopes:['instance','client']});for(let i=0;i<767;i++)f.runtime.capture.catalog.register(ns('fqdn',{kind:'client',id:'10.0.'+Math.floor(i/256)+'.'+i%256}),FROM);const newer=FROM+300000;f.ready(newer);assert.equal((await f.runtime.runOnce()).state,'sealed');assert.equal((await f.runtime.capture.service.windowSeal(ns(),newer)).result.state,'sealed-passive-window');assert.equal((await f.runtime.capture.service.windowSeal(ns(),FROM)).result.state,'not-recorded');});

const W=300000;
async function matureOwner(t,domains=['first.example','second.example'],{infoEnabled=true,withCore=true}={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-first-delivery-')),analyticsFile=path.join(dir,'analytics.sqlite'),file=path.join(dir,'security-first-seen.sqlite'),store=new AnalyticsStore(analyticsFile),health=new StorageHealth(analyticsFile,64*1024**2,0),collector={instance:'fixture',bufferedEvents:0,bufferedBytes:0,maxBufferedEvents:1000,maxBufferedBytes:4194304,lastFlushError:null,stopping:false,continuousThrough:START+1,liveWindowMs:30000};let at=START+1;store.storageHealth=health;
 const base={store,collector,now:()=>at,storageHealth:health,mode:'continuous',enabled:true};
 const core=createSecurityRuntime({...base,file:path.join(dir,'security-core.sqlite')});
 const runtime=new SecurityFirstSeenRuntime({...base,core:withCore?core:null,file,infoEnabled,kinds:['fqdn']});
 t.after(async()=>{
  await runtime.close();await core.close();store.close();
  const actual=fs.realpathSync(dir),relative=path.relative(fs.realpathSync(os.tmpdir()),actual);
  assert(relative&&!path.isAbsolute(relative)&&relative.split(path.sep).length===1&&relative.startsWith('atlas-first-delivery-')&&!fs.lstatSync(dir).isSymbolicLink());
  fs.rmSync(actual,{recursive:true,force:true});
 });
 const source=runtime.capture.service,dest=core.capture.service;
 const start=await source.status();
 assert(!start.error,start.error);
 const state={generation:start.result.context.generation,last_sequence:0};
 assert.equal((await dest.coreState()).result.instance,'fixture');
 // Seed only durable closed history. The candidate must enter through the
 // analytics commit hook and earn its own RAM obligation, ACK and closure.
 for(let n=0;n<2016;n++){
  const fromMs=FROM+n*W;
  at=fromMs+W+120000;
  collector.continuousThrough=at;
  const candidate={fromMs,toMs:fromMs+W,captureStartedAtMs:START+1,state:'captured-empty',readyForSeal:true,durable:false,completeTraffic:false,eligibleForAlert:false,admitted:0,settled:0,queries:0,expected:0,confirmed:0,unknown:0,excluded:0,generation:null,source:{fromMs,toMs:fromMs+W,coverage:'observed',collector:'ready',state:'observed',reason:'captured-window',provenance:{scope:'captured-passive-cursor-windows',completeTraffic:false,fromCaptureStart:true,retained:true,pending:false,loss:false,intervals:1,reason:null,closed:true}}};
  const ack=await source.sealWindow({namespace:ns(),expectedState:{generation:state.generation,lastSequence:0},candidate});
  assert(!ack.error,JSON.stringify({n,error:ack.error}));
 }
 assert.equal((await source.windowStreak(ns())).result.record.windows,2016);
 const from=FROM+2016*W;
 const set=n=>{at=n;collector.continuousThrough=n;};
 const metadata=to=>({newScan:true,scan:null,coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from,to},lastSuccess:at,gaps:[]});
 set(from+150000);
 store.commitPage('fixture',domains.map(domain=>({
  timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain,
  type:'A',status:'NOERROR',filteringKnown:true,filtered:false,answer:[]
 })),metadata(at));
 store.completeBatch(store.pending(256).map(({id})=>({id,lookups:[]})));
 await core.capture.idle();
 set(from+211000);
 await core.controller.runOnce();
 await runtime.capture.flush();
 const response=await source.status();
 assert(!response.error,JSON.stringify({error:response.error,state:runtime.status(),core:core.capture.stats()}));
 const captured=response.result;
 assert.equal(captured.novelty.rows,infoEnabled===true&&withCore?domains.length:0,JSON.stringify(runtime.status()));
 set(from+W+120000);
 store.commitPage('fixture',[],metadata(from+W));
 await core.capture.idle();
 await core.controller.runOnce();
 assert.equal(runtime.capture.windowQuality(ns(),from,from+W,collector).readyForSeal,true);
 assert.equal((await runtime.runOnce()).state,'sealed');
 return {runtime,core,source,dest,from,set,now:()=>at,dir,file};
}
test('automatic First Seen delivery with real capture, retained cursor proof and two workers recovers the first lost reply',async t=>{
 const f=await matureOwner(t),{runtime,source,dest}=f;
 let sends=0,lookups=0,committed=null;
 const send=dest.firstSeenInfo.bind(dest),lookup=dest.lookupFirstSeenInfo.bind(dest);
 t.mock.method(dest,'firstSeenInfo',async(...args)=>{
  const reply=await send(...args);
  assert(!reply.error,reply.error);
  if(++sends===1){
   committed=reply.result;
   return {error:'security-core-response-lost',outcome:'unknown'};
  }
  return reply;
 });
 t.mock.method(dest,'lookupFirstSeenInfo',async(...args)=>{lookups++;return lookup(...args);});
 const turn=observeInfoTurn(t,f);
 await turn();
 assert(committed,JSON.stringify(runtime.status()));
 assert.equal((await source.status()).result.novelty.rows,2);
 for(let i=0;i<4;i++){await turn();if((await source.status()).result.novelty.rows===0)break;}
 assert.equal((await source.status()).result.novelty.rows,0,JSON.stringify(runtime.status()));
 const page=(await dest.listAlerts({indicator:'first-seen'})).result;
 assert.equal(page.items.length,2);
 assert.equal(sends,2);
 assert.equal(lookups,1);
 assert.deepEqual(page.items.map(v=>v.latest.value).sort(),['first.example','second.example']);
 assert(page.items.every(v=>v.count===1&&v.latest.observedWindows===2016&&v.latest.firstEver===false));
 assert.equal(new Set(page.items.map(r=>r.lastEventId)).size,2);
 assert.equal((await source.status()).result.lastSequence,1);
 assert.equal(runtime.status().buffer.reconciliationRequired,false);
});

function observeInfoTurn(t,f){
 // Record the real owner operation without polling either service while the
 // automatic tick is in progress. A tick that skips Info is a failed assertion.
 let turn;
 const prepare=f.runtime.prepareNextInfo.bind(f.runtime);
 t.mock.method(f.runtime,'prepareNextInfo',options=>{
  const result=prepare(options);
  result.then(turn.resolve,turn.reject);
  return result;
 });
 return async()=>{
  f.set(f.now()+6000);
  turn=Promise.withResolvers();
  assert.equal(f.runtime.requestTick(),true);
  let timer;
  try{
   return await Promise.race([turn.promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Missing Info turn '+JSON.stringify(f.runtime.status()))),5000);
   })]);
  }finally{clearTimeout(timer);}
 };
}
test('real capture flags a late source gap between the destination commit and the local acknowledgement',async t=>{
 const f=await matureOwner(t),{runtime,source,dest,from}=f;
 const turn=observeInfoTurn(t,f);
 const send=dest.firstSeenInfo.bind(dest);
 let committed;
 t.mock.method(dest,'firstSeenInfo',async(...args)=>{
  const reply=await send(...args);
  assert(!reply.error,reply.error);
  committed=reply.result;
  runtime.capture.observeCoverage({admissions:0,metadata:[{
   coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from,to:from+W},
   lastSuccess:f.now(),gaps:[{from:from+1,to:from+2}]
  }]});
  return reply;
 });
 const result=await turn();
 assert(committed);
 assert.equal(result.state,'deferred');
 assert.equal(runtime.status().buffer.gapPending,true);
 assert.equal((await source.status()).result.novelty.rows,2);
 assert.equal((await dest.listAlerts({indicator:'first-seen'})).result.items.length,1);
 await runtime.capture.flush();
 const scan=(await source.unconfirmedInfo({after:null})).result;
 assert.equal(scan.identity.eventId,committed.eventId);
 assert.equal((await turn()).state,'recovered');
 assert.equal((await source.status()).result.novelty.rows,1);
 assert.equal((await dest.listAlerts({indicator:'first-seen'})).result.items.length,1);
 assert.equal(dest.firstSeenInfo.mock.callCount(),1);
 assert.equal((await source.unconfirmedInfo({after:null})).result.identity,null);
});

test('mature Info load drains exactly one notice per eligible tick with unchanged source sequence',async t=>{
 const domains=Array.from({length:24},(_,i)=>'load-'+i+'.example');
 const f=await matureOwner(t,domains),turn=observeInfoTurn(t,f);
 const before=await f.source.status();
 const samples=[],unique=new Set();
 const cpuBefore=process.cpuUsage(),started=performance.now();
 const sourceBefore=f.source.stats(),coreBefore=f.dest.stats();
 let rssSampleMax=process.memoryUsage.rss();
 for(let index=0;index<domains.length;index++){
  const start=performance.now(),reply=await turn();
  samples.push(performance.now()-start);
  assert.equal(reply.state,'delivered',JSON.stringify(reply));
  assert.equal(reply.duplicate,false);
  assert(!unique.has(reply.id));
  unique.add(reply.id);
  rssSampleMax=Math.max(rssSampleMax,process.memoryUsage.rss());
 }
 const elapsedMs=performance.now()-started,cpu=process.cpuUsage(cpuBefore);
 const sourceAfter=f.source.stats(),coreAfter=f.dest.stats();
 const after=await f.source.status();
 assert.equal(after.result.lastSequence,before.result.lastSequence);
 assert.equal(after.result.context.generation,before.result.context.generation);
 assert.equal(after.result.novelty.rows,0);
 assert.equal(after.result.novelty.expired,0);
 assert.equal(after.result.decisions.rows,domains.length);
 assert.equal(after.result.entries,domains.length);
 const received=[];
 let afterKey=null;
 do{
  const alerts=await f.dest.listAlerts({indicator:'first-seen',after:afterKey});
  assert(!alerts.error,alerts.error);
  const page=alerts.result;
  for(const item of page.items){
   assert.equal(item.count,1);
   assert.equal(item.severity,'info');
   assert.equal(item.latest.completeTraffic,false);
   received.push(item.latest.value);
  }
  afterKey=page.after;
 }while(afterKey!==null&&received.length<=domains.length);
 assert.deepEqual(received.sort(),domains.sort());
 assert.equal(f.runtime.status().buffer.reconciliationRequired,false);
 samples.sort((a,b)=>a-b);
 const dbBytes=Object.fromEntries(['security-core.sqlite','security-first-seen.sqlite','security-alerts.sqlite'].map(file=>[file,fs.statSync(path.join(f.dir,file)).size]));
 const report={platform:process.platform,arch:process.arch,node:process.version,n:samples.length,spacingMsSynthetic:6000,
  phase:'delivery only after real capture and durable sealing',elapsedMs,cpuMs:(cpu.user+cpu.system)/1000,
  medianMs:samples[11],p95Ms:samples[Math.ceil(0.95*samples.length)-1],maxMs:samples.at(-1),rssSampleMax,dbBytes,
  sourceRPC:sourceAfter.completed-sourceBefore.completed,coreRPC:coreAfter.completed-coreBefore.completed};
 assert(Number.isSafeInteger(report.sourceRPC)&&Number.isSafeInteger(report.coreRPC));
 assert(report.dbBytes['security-first-seen.sqlite']<=8*1024**2);
 assert(report.dbBytes['security-alerts.sqlite']<=16*1024**2);
 t.diagnostic('First Seen mature delivery '+JSON.stringify(report));
});

test('mature registry without the Info gate preserves positive observations and emits zero tickets',async t=>{
 const f=await matureOwner(t,['standalone.example'],{infoEnabled:false});
 const state=(await f.source.status()).result;
 assert.equal(state.novelty.rows,0);
 assert.equal(state.entries,1);
 assert.equal(state.lastSequence,1);
 assert.equal(state.decisions.rows,0);
 assert.equal(f.runtime.status().infoEnabled,false);
 assert.equal((await f.source.get(ns(),'standalone.example')).result.state,'known');
 assert.equal((await f.dest.listAlerts({indicator:'first-seen'})).result.items.length,0);
 assert.equal((await f.source.windowStreak(ns())).result.record.windows,2017);
});
