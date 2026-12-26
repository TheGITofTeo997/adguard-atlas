import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {once} from 'node:events';import {createRequire} from 'node:module';import {DatabaseSync} from 'node:sqlite';
import {AnalyticsStore} from '../server/analytics-store.js';import {StorageHealth} from '../server/storage-health.js';import {createSecurityFirstSeenRuntime,firstSeenEnvironment} from '../server/security-first-seen-runtime.js';import {registerSecurityFirstSeenRoutes,SECURITY_FIRST_SEEN_ROUTE as ROUTE} from '../server/security-first-seen-routes.js';import {createAuth} from '../server/auth.js';import {SecurityFirstSeenStore} from '../server/security-first-seen-store.js';import {SecurityController} from '../server/security-core-controller.js';
import {createSecurityRuntime} from '../server/security-core-runtime.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url),express=require('express'),NOW=Date.UTC(2026,11,18,16,0,30);
function fixture(t,options={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-first-runtime-')),analyticsFile=path.join(dir,'analytics.sqlite'),file=path.join(dir,'security-first-seen.sqlite'),health=new StorageHealth(analyticsFile,64*1024**2,0),store=new AnalyticsStore(analyticsFile),collector={instance:'fixture',bufferedEvents:0,bufferedBytes:0,maxBufferedEvents:1000,maxBufferedBytes:4194304,lastFlushError:null,stopping:false};let at=NOW,enrich=false;store.storageHealth=health;const runtime=createSecurityFirstSeenRuntime({enabled:true,mode:'continuous',store,collector,file,storageHealth:health,getEnrichment:()=>enrich,now:()=>at,kinds:['fqdn'],...options});t.after(async()=>{await runtime?.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});const entry=(name='fixture',timestamp=at)=>({timestamp:new Date(timestamp),timestampRaw:new Date(timestamp).toISOString(),client:'192.0.2.1',domain:name+'.example',type:'A',status:'NOERROR',filteringKnown:true,filtered:false,answer:[]});return {dir,file,health,store,collector,runtime,entry,setNow:n=>at=n,enrich:v=>enrich=v,put(){store.commitPage('fixture',[entry()],{newScan:true,scan:null,coverageWindow:{mode:'live'}});const id=store.pending()[0].id;store.completeBatch([{id,lookups:[]}]);}};}
test('environment is literal opt-in with bounded explicit enum configuration and bundled PSL hash',()=>{assert.deepEqual(firstSeenEnvironment(),{enabled:false});assert.deepEqual(firstSeenEnvironment({ATLAS_SECURITY_FIRST_SEEN_ENABLED:'TRUE',ATLAS_SECURITY_FIRST_SEEN_KINDS:'invalid'}),{enabled:false});const enabled=firstSeenEnvironment({ATLAS_SECURITY_FIRST_SEEN_ENABLED:'true'});assert(enabled.enabled);assert.deepEqual(enabled.kinds,['registrable-domain','country']);assert.match(enabled.pslSha256,/^[a-f0-9]{64}$/);assert.deepEqual(firstSeenEnvironment({ATLAS_SECURITY_FIRST_SEEN_ENABLED:'true',ATLAS_SECURITY_FIRST_SEEN_KINDS:'fqdn',ATLAS_SECURITY_FIRST_SEEN_SCOPES:'instance,client',ATLAS_SECURITY_FIRST_SEEN_PRIVATE_SUFFIXES:'false'}).scopes,['instance','client']);for(const patch of [{ATLAS_SECURITY_FIRST_SEEN_KINDS:'bad'},{ATLAS_SECURITY_FIRST_SEEN_KINDS:'fqdn,fqdn'},{ATLAS_SECURITY_FIRST_SEEN_SCOPES:'device'},{ATLAS_SECURITY_FIRST_SEEN_PRIVATE_SUFFIXES:'maybe'}])assert.throws(()=>firstSeenEnvironment({ATLAS_SECURITY_FIRST_SEEN_ENABLED:'true',...patch}),/Invalid First Seen configuration/);});
test('runtime requires literal enabled/continuous/store/collector; empty status and ticks create no files',async t=>{for(const options of [{},{enabled:'true',mode:'continuous'},{enabled:true,mode:'legacy'},{enabled:true,mode:'continuous'}])assert.equal(createSecurityFirstSeenRuntime(options),null);const f=fixture(t);assert.equal(f.runtime.status().state,'awaiting-source');assert.equal(f.runtime.status().coverage,'unknown');assert.equal((await f.runtime.runOnce()).state,'not-due');assert(!fs.existsSync(f.file));assert.equal(f.runtime.capture.service.stats().starts,0);});
test('existing tick persists only due live batches, maintains bounded metadata and never scans raw history',async t=>{const f=fixture(t);f.put();await f.runtime.capture.idle();assert(!fs.existsSync(f.file));f.setNow(NOW+60000);f.store.pending=()=>{throw Error('forbidden raw scan');};assert.equal((await f.runtime.runOnce()).state,'flushed');const s=(await f.runtime.capture.service.status()).result;assert.equal(s.entries,1);assert.equal(s.lastSequence,1);assert.equal(f.runtime.status().eligibleForAlert,false);const stats=f.runtime.capture.service.stats();f.setNow(NOW+61000);await f.runtime.runOnce();assert.deepEqual(f.runtime.capture.service.stats(),stats);});
test('M0 pressure and Core work defer optional RPCs without losing committed M0 or creating First Seen DB',async t=>{const core={controller:{running:null,scheduled:false},capture:{running:null,scheduled:false,stopping:false,queue:[],lossRange:null,service:{stats:()=>({inFlight:0,queued:0,workerAlive:false})}}},f=fixture(t,{core});f.put();await f.runtime.capture.idle();f.setNow(NOW+60000);for(const patch of ['pending','enrich','buffer','bytes','flush','stopping','core']){if(patch==='pending')f.store.pendingEvents=1;if(patch==='enrich')f.enrich(true);if(patch==='buffer')f.collector.bufferedEvents=251;if(patch==='bytes')f.collector.bufferedBytes=262145;if(patch==='flush')f.collector.lastFlushError='fixture';if(patch==='stopping')f.collector.stopping=true;if(patch==='core')core.controller.running=Promise.resolve();assert.equal(f.runtime.allowed(),false);await f.runtime.runOnce();assert.equal(f.runtime.capture.service.stats().starts,0);f.store.pendingEvents=0;f.enrich(false);f.collector.bufferedEvents=0;f.collector.bufferedBytes=0;f.collector.lastFlushError=null;f.collector.stopping=false;core.controller.running=null;f.setNow(NOW+61000);}assert(!fs.existsSync(f.file));assert.equal(f.store.counts().events,1);});
test('Core settlement invokes optional tick after clearing its running lease; callback exceptions cannot fail Core',async()=>{const capture={pending:new Map(),service:{stats:()=>({})}},controller=new SecurityController({capture,collector:{},now:()=>NOW});controller.work=async()=>({state:'idle'});let called=0;controller.onSettled=()=>{assert.equal(controller.running,null);called++;throw Error('optional failure');};assert.equal((await controller.runOnce()).state,'idle');assert.equal(called,1);});
test('explicit inspection reports bounded metadata only, issues one revision and never claims complete traffic',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();const r=await f.runtime.inspect();assert(!r.error,r.error);assert(r.result.canReconcile);assert.match(r.result.revision,/^[a-f0-9]{64}$/);assert.equal(r.result.entries,0);assert.equal(r.result.completeTraffic,false);assert.equal(r.result.eligibleForAlert,false);assert(!JSON.stringify(r).includes('fixture.example'));const lock=new DatabaseSync(f.file);try{lock.exec('BEGIN EXCLUSIVE;ROLLBACK');}finally{lock.close();}const result=await f.runtime.reconcile(r.result.revision);assert.equal(result.result.reconciled,true);assert.equal(f.runtime.capture.buffer.stats().reconciliationRequired,false);assert.equal((await f.runtime.reconcile(r.result.revision)).error,'security-first-seen-recovery-conflict');});
test('changed loss, stale owner revision and expired preview reject manual recovery without clearing uncertainty',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();let preview=(await f.runtime.inspect()).result;f.runtime.capture.buffer.markLoss(NOW-1);assert.equal((await f.runtime.reconcile(preview.revision)).error,'security-first-seen-recovery-conflict');preview=(await f.runtime.inspect()).result;f.setNow(NOW+60001);assert.equal((await f.runtime.reconcile(preview.revision)).error,'security-first-seen-recovery-conflict');assert(f.runtime.capture.buffer.stats().reconciliationRequired);});
test('worker state changing after preview refuses reconciliation instead of marking a different generation',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();const preview=(await f.runtime.inspect()).result;await f.runtime.capture.service.noteGap(NOW-10,NOW);const result=await f.runtime.reconcile(preview.revision);assert.equal(result.error,'security-first-seen-recovery-conflict');assert(f.runtime.capture.buffer.stats().reconciliationRequired);});
test('gap expected state is checked inside the SQLite transaction before mutation',t=>{const f=fixture(t),s=new SecurityFirstSeenStore({file:f.file,instance:'fixture',now:()=>NOW});try{const generation=s.state().generation,exec=s.db.exec.bind(s.db);s.db.exec=sql=>{const result=exec(sql);if(sql==='BEGIN IMMEDIATE')s.db.prepare('UPDATE state SET generation=generation+1').run();return result;};assert.throws(()=>s.noteGap(NOW-10,NOW,{expectedState:{generation,lastSequence:0}}),/recovery-conflict/);assert.equal(s.state().generation,generation);assert.equal(s.state().gap_from,null);assert.equal(s.db.isTransaction,false);}finally{s.close();}});
test('uncertain maintenance blocks future automatic mutation and requires explicit inspection',async t=>{const f=fixture(t);f.put();await f.runtime.capture.idle();const prune=f.runtime.capture.service.prune;f.runtime.capture.service.prune=async()=>({error:'security-first-seen-sqlite-busy',outcome:'unknown'});f.setNow(NOW+60000);assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert(f.runtime.capture.buffer.stats().reconciliationRequired);f.runtime.capture.service.prune=prune;const preview=(await f.runtime.inspect()).result;assert((await f.runtime.reconcile(preview.revision)).result.reconciled);assert.equal((await f.runtime.capture.service.status()).result.lastSequence,1);});
test('close flushes after collector stopping but still refuses unfinished M0 work',async t=>{const f=fixture(t);f.put();await f.runtime.capture.idle();f.collector.stopping=true;const closed=await f.runtime.close();assert.equal(closed.captureIncomplete,false);assert.equal(f.store.securityFirstSeen,null);assert.equal(f.runtime.capture.service.stats().workerAlive,false);const db=new DatabaseSync(f.file);try{assert.equal(db.prepare('SELECT entries_count n FROM state').get().n,1);}finally{db.close();}const g=fixture(t);g.put();await g.runtime.capture.idle();g.store.pendingEvents=1;const deferred=await g.runtime.close();assert(deferred.captureIncomplete);assert(!fs.existsSync(g.file));g.store.pendingEvents=0;});
async function api(t,{enabled=true}={}){const f=fixture(t,{enabled}),auth=createAuth({user:'fixture',password:'synthetic-only',secret:'synthetic-first-seen-api-secret'});let cookie;auth.issue({cookie(k,v){cookie=k+'='+v;}},false);const app=express();app.use(auth.require);registerSecurityFirstSeenRoutes(app,{runtime:f.runtime,now:()=>NOW,json:express.json({limit:'2kb',inflate:false})});const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));const url='http://127.0.0.1:'+server.address().port+ROUTE;return {...f,url,cookie,post:(body,headers={},extra={})=>fetch(url,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body),...extra})};}
test('API session/OFF gates and status GET/HEAD never start a worker',async t=>{const f=await api(t,{enabled:false});assert.equal((await fetch(f.url,{headers:{Accept:'application/json'}})).status,401);const r=await fetch(f.url,{headers:{Cookie:f.cookie}});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal((await r.json()).enabled,false);assert.equal((await f.post({view:'inspect'})).status,404);assert(!fs.existsSync(f.file));const g=await api(t);assert.equal((await fetch(g.url,{method:'HEAD',headers:{Cookie:g.cookie}})).status,200);assert.equal(g.runtime.capture.service.stats().starts,0);});
test('API strict body/origin/confirmation rejects before dispatch and does not consume rate',async t=>{const f=await api(t);const restart={view:'reconcile',revision:'a'.repeat(64),confirmation:'restart-info'};
for(const body of [restart,...[null,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1].map(expiredTickets=>({...restart,expiredTickets})),
 {...restart,expiredTickets:1,confirmation:'mark-gap'},{...restart,expiredTickets:1,extra:true},{},{view:'inspect',extra:1},{view:'reconcile',revision:'a'.repeat(64),confirmation:'yes'},{view:'flush'},{view:'inspect',filters:{}}])assert.equal((await f.post(body)).status,400);assert.equal((await f.post({view:'inspect'},{Origin:'https://example.invalid'})).status,403);assert.equal((await f.post({view:'inspect'},{'Sec-Fetch-Site':'cross-site'})).status,403);assert.equal((await f.post('x'.repeat(3000))).status,413);assert.equal(f.runtime.capture.service.stats().starts,0);const r=await f.post({view:'inspect'});assert.equal(r.status,200);assert.equal((await f.post({view:'inspect'})).status,429);});
test('API explicit revision confirmation recovers a gap without replaying or exposing query names',async t=>{const f=await api(t);f.runtime.capture.buffer.requireReconciliation();const preview=await (await f.post({view:'inspect'})).json();assert(preview.result.canReconcile);const r=await f.post({view:'reconcile',revision:preview.result.revision,confirmation:'mark-gap'});assert.equal(r.status,200);const body=await r.json();assert.equal(body.result.coverage,'gapped');assert.equal(body.result.eligibleForAlert,false);assert(!JSON.stringify(body).includes('fixture.example'));assert.equal((await f.runtime.capture.service.status()).result.lastSequence,0);});
test('API stale revisions require reload; unknown errors stay sanitized and never report success',async t=>{const f=await api(t);f.runtime.capture.buffer.requireReconciliation();assert.equal((await f.post({view:'inspect'})).status,200);let r=await f.post({view:'reconcile',revision:'a'.repeat(64),confirmation:'mark-gap'});assert.equal(r.status,409);assert.equal((await r.json()).reloadRequired,true);const g=await api(t);g.runtime.reconcile=async()=>({error:'private-path-and-secret',outcome:'unknown'});r=await g.post({view:'reconcile',revision:'a'.repeat(64),confirmation:'mark-gap'});assert.equal(r.status,503);const body=await r.json();assert.equal(body.error,'security-first-seen-unavailable');assert(body.reloadRequired);assert(!JSON.stringify(body).includes('secret'));});
test('API disconnect aborts the active operation without starting an unrelated worker',async t=>{const f=await api(t);let enter,finish;const entered=new Promise(r=>enter=r),finished=new Promise(r=>finish=r);f.runtime.inspect=({signal})=>new Promise(resolve=>{enter();signal.addEventListener('abort',()=>{finish();resolve({error:'security-first-seen-cancelled',outcome:'failed'});},{once:true});});const abort=new AbortController(),pending=f.post({view:'inspect'},{},{signal:abort.signal}).catch(error=>error);await entered;abort.abort();await pending;await finished;assert.equal(f.runtime.capture.service.stats().starts,0);});
test('worker activity invalidates main quota cache; actual companion pressure defers both M0 and optional work',async t=>{const f=fixture(t);assert.equal(f.health.sample().projectionFiles.find(r=>r.name==='security-first-seen.sqlite').dbBytes,0);assert(!(await f.runtime.inspect()).error);assert(f.health.sample().projectionFiles.find(r=>r.name==='security-first-seen.sqlite').dbBytes>0);fs.writeFileSync(f.file+'-wal',Buffer.alloc(2097152));f.health.quotaBytes=2097152;f.health.invalidate();const before=f.runtime.capture.service.stats();assert.equal(f.runtime.allowed(),false);assert.equal((await f.runtime.inspect()).error,'security-first-seen-deferred');assert.throws(()=>f.put(),e=>e.code==='ATLAS_STORAGE_PRESSURE');assert.deepEqual(f.runtime.capture.service.stats(),before);fs.truncateSync(f.file+'-wal',0);f.health.quotaBytes=64*1024**2;f.health.invalidate();assert(!(await f.runtime.inspect()).error);});
test('M0 admission or new loss during inspection invalidates its preview while preserving the M0 commit',async t=>{const f=fixture(t),status=f.runtime.capture.service.status;f.runtime.capture.service.status=async(...args)=>{const reply=await status(...args);f.put();return reply;};assert.equal((await f.runtime.inspect()).error,'security-first-seen-deferred');assert.equal(f.store.pendingEvents,0);assert.equal(f.store.counts().events,1);await f.runtime.capture.idle();f.runtime.capture.service.status=async(...args)=>{const reply=await status(...args);f.runtime.capture.buffer.markLoss(NOW);return reply;};assert.equal((await f.runtime.inspect()).error,'security-first-seen-deferred');f.runtime.capture.service.status=status;});
test('maintenance is limited to one bounded prune per minute; Core becoming busy prevents the next RPC',async t=>{const core={controller:{running:null,scheduled:false},capture:{running:null,scheduled:false,stopping:false,queue:[],lossRange:null,service:{stats:()=>({inFlight:0,queued:0,workerAlive:false})}}},f=fixture(t,{core});await f.runtime.inspect();let calls=0;const prune=f.runtime.capture.service.prune;f.runtime.capture.service.prune=(...args)=>{calls++;return prune(...args);};await f.runtime.runOnce();assert.equal(calls,1);f.setNow(NOW+1000);await f.runtime.runOnce();assert.equal(calls,1);f.setNow(NOW+60000);core.controller.scheduled=true;await f.runtime.runOnce();assert.equal(calls,1);core.controller.scheduled=false;f.setNow(NOW+61000);await f.runtime.runOnce();assert.equal(calls,2);});
test('explicit gap CAS rejects a state changed between buffer read and worker dispatch',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();const preview=(await f.runtime.inspect()).result,noteGap=f.runtime.capture.service.noteGap;f.runtime.capture.service.noteGap=async(...args)=>{await noteGap(NOW-100,NOW-50);return noteGap(...args);};const result=await f.runtime.reconcile(preview.revision);assert.equal(result.error,'security-first-seen-recovery-conflict');assert(f.runtime.capture.buffer.stats().reconciliationRequired);const state=(await f.runtime.capture.service.status()).result;assert.equal(state.context.gap.toMs,NOW-50);});
test('real lost committed response requires fresh-owner inspection and resumes only new observations',async t=>{const f=fixture(t,{deadlineMs:500,workerUrl:new URL('./security-first-seen-worker-fixture.mjs',import.meta.url)});fs.writeFileSync(f.file+'.fault','after-commit');f.put();await f.runtime.capture.idle();f.setNow(NOW+60000);assert.equal((await f.runtime.runOnce()).state,'reconciliation-required');assert.equal(fs.readFileSync(f.file+'.entered','utf8'),'after-commit');for(let i=0;i<100&&f.runtime.capture.service.stats().workerAlive;i++)await new Promise(r=>setTimeout(r,10));assert.equal(f.runtime.capture.service.stats().workerAlive,false);fs.writeFileSync(f.file+'.fault','healthy');const preview=(await f.runtime.inspect()).result;assert.equal(preview.lastSequence,1);assert.equal(preview.generation,2);assert.deepEqual(preview.lossRange,{fromMs:NOW,toMs:NOW+1});assert((await f.runtime.reconcile(preview.revision)).result.reconciled);assert.equal(f.runtime.capture.buffer.stats().committedGroups,0);f.put();await f.runtime.capture.idle();f.setNow(NOW+120000);assert.equal((await f.runtime.runOnce()).state,'flushed');assert.equal((await f.runtime.capture.service.status()).result.lastSequence,2);assert.equal(f.runtime.capture.buffer.stats().committedGroups,1);});
test('actual Core ingestion and controller settlement allow lower-priority First Seen progress on the existing tick',async t=>{const f=fixture(t),core=createSecurityRuntime({enabled:true,mode:'continuous',store:f.store,collector:f.collector,file:path.join(f.dir,'security-core.sqlite'),storageHealth:f.health,now:()=>NOW});try{f.runtime.core=core;core.controller.onSettled=()=>f.runtime.requestTick();f.put();await core.capture.idle();await f.runtime.capture.idle();assert.equal(core.capture.stats().accepted,1);assert.equal(f.store.pendingEvents,0);f.setNow(NOW+60000);await core.controller.runOnce();for(let i=0;i<100&&!fs.existsSync(f.file);i++)await new Promise(r=>setTimeout(r,10));assert(fs.existsSync(f.file));for(let i=0;i<100&&(!f.runtime.status().last||f.runtime.capture.service.stats().inFlight||f.runtime.capture.buffer.stats().running);i++)await new Promise(r=>setTimeout(r,10));assert.equal(f.runtime.status().last?.state,'flushed');const result=await f.runtime.inspect();assert(!result.error,result.error);assert.equal(result.result.lastSequence,1);assert.equal(result.result.completeTraffic,false);}finally{await core.close();}});

test('authenticated audit route enforces body/origin/rate gates and records the explicit user recovery',async t=>{const f=await api(t);f.runtime.capture.buffer.requireReconciliation();assert.equal((await fetch(f.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({view:'audit',before:null,limit:16})})).status,401);for(const q of [{view:'audit',before:null,limit:33},{view:'audit',before:-1,limit:16},{view:'audit',before:null,limit:16,actor:'admin'}])assert.equal((await f.post(q)).status,400);assert.equal((await f.post({view:'audit',before:null,limit:16},{Origin:'https://foreign.invalid'})).status,403);assert.equal(f.runtime.capture.service.stats().starts,0);let r=await f.post({view:'audit',before:null,limit:16});assert.equal(r.status,200);assert.equal((await r.json()).result.retained,0);assert.equal((await f.post({view:'audit',before:null,limit:16})).status,429);const preview=(await(await f.post({view:'inspect'})).json()).result;r=await f.post({view:'reconcile',revision:preview.revision,confirmation:'mark-gap'});assert.equal(r.status,200);assert.equal((await r.json()).result.recoveryId,1);const audit=(await f.runtime.recoveryAudit({before:null,limit:16})).result;assert.equal(audit.items[0].actor,'user');assert.equal(audit.items[0].status,'applied');assert.equal(audit.items[0].appliedGeneration,2);assert(!JSON.stringify(audit).includes('fixture.example'));});
test('new loss after durable recovery intent refuses the old approval and preserves intent-only evidence',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();const preview=(await f.runtime.inspect()).result,begin=f.runtime.capture.service.beginRecovery;let gaps=0;f.runtime.capture.service.beginRecovery=async(...args)=>{const r=await begin(...args);f.runtime.capture.buffer.markLoss(NOW-5,NOW);return r;};f.runtime.capture.service.noteGap=async()=>{gaps++;throw Error('must not dispatch changed request');};assert.equal((await f.runtime.reconcile(preview.revision)).error,'security-first-seen-recovery-conflict');assert.equal(gaps,0);const audit=(await f.runtime.recoveryAudit({before:null,limit:16})).result;assert.equal(audit.items.length,1);assert.equal(audit.items[0].status,'intent');assert.equal((await f.runtime.capture.service.status()).result.context.generation,1);});
test('lost intent acknowledgement never proceeds to the generation-changing gap action',async t=>{const f=fixture(t);f.runtime.capture.buffer.requireReconciliation();const preview=(await f.runtime.inspect()).result,begin=f.runtime.capture.service.beginRecovery;let gaps=0;f.runtime.capture.service.beginRecovery=async(...args)=>{await begin(...args);return {error:'security-first-seen-worker-timeout',outcome:'unknown'};};f.runtime.capture.service.noteGap=async()=>{gaps++;throw Error('must not apply unacknowledged intent');};assert.equal((await f.runtime.reconcile(preview.revision)).outcome,'unknown');assert.equal(gaps,0);assert.equal((await f.runtime.recoveryAudit({before:null,limit:16})).result.items[0].status,'intent');assert(f.runtime.capture.buffer.stats().reconciliationRequired);});

test('Info owner yields to primary work and fences a changed source after prepare',async t=>{
 const f=fixture(t),owner=f.runtime,c=owner.capture,service=c.service;
 assert.equal((await owner.prepareNextInfo()).state,'deferred');
 assert(!fs.existsSync(f.file));
 f.put();
 await c.flush();
 const original=(await service.status()).result;
 assert.equal(original.schemaVersion,7);
 assert.equal((await owner.prepareNextInfo()).state,'idle');
 const key='a'.repeat(64),revision='b'.repeat(64);
 const {firstSeenHash}=await import('../server/security-first-seen-data.js');
 const id=firstSeenHash(JSON.stringify(['first-seen-info',1,key]));
 const namespace={version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1};
 const fromMs=Math.floor(NOW/300000)*300000;
 const page={version:1,generation:original.context.generation,lastSequence:original.lastSequence,
  after:key,checked:1,candidate:{key,id,revision,namespace,fromMs,prepared:false},eligibleForAlert:false};
 let reads=0,writes=0,change=false,source='stable';
 t.mock.method(service,'status',async()=>({result:{...original,novelty:{...original.novelty,rows:1}}}));
 t.mock.method(service,'selectNovelty',async req=>{
  reads++;
  assert.equal(req.after,null);
  assert.deepEqual(req.expectedState,{generation:page.generation,lastSequence:page.lastSequence});
  return {result:page};
 });
 t.mock.method(c,'windowQuality',()=>({readyForSeal:true}));
 t.mock.method(c.quality,'revision',()=>source);
 t.mock.method(service,'prepareNovelty',async req=>{
  writes++;
  assert.equal(req.revision,revision);
  if(change)source='lost';
  return {result:{id,status:'prepared',duplicate:false,revision:1,evidenceRevision:revision,eligibleForAlert:false}};
 });
 f.enrich(true);
 assert.equal((await owner.prepareNextInfo()).state,'deferred');
 assert.equal(reads,0);
 f.enrich(false);
 const result=await owner.prepareNextInfo();
 assert.equal(result.state,'prepared');
 assert.equal(result.after,key);
 assert.equal(result.eligibleForAlert,false);
 assert.equal(writes,1);
 change=true;
 assert.equal((await owner.prepareNextInfo()).state,'reconciliation-required');
 assert.equal((await owner.prepareNextInfo()).state,'deferred');
 assert.equal(writes,2);
 assert.equal(owner.status().alerts,false);
});

test('Info runtime checks receiver epoch, recovers a lost reply and commits a single source acknowledgement',async t=>{
 const provider={stats:()=>({}),coreState:async()=>({result:{instance:'fixture',epoch:1}})};
 const core={canRead:()=>true,capture:{service:provider,queue:[]}};
 const f=fixture(t,{infoEnabled:true,core}),owner=f.runtime,c=owner.capture,service=c.service;
 assert.equal((await owner.prepareNextInfo()).state,'deferred');
 assert(!fs.existsSync(f.file));
 f.put();
 f.store.securityCore=core.capture;
 t.after(()=>{if(f.store.securityCore===core.capture)delete f.store.securityCore;});
 await c.flush();
 const original=(await service.status()).result;
 assert.equal(original.schemaVersion,7);
 assert.equal((await owner.prepareNextInfo()).state,'idle');
 const key='a'.repeat(64),revision='b'.repeat(64);
 const {firstSeenHash}=await import('../server/security-first-seen-data.js');
 const id=firstSeenHash(JSON.stringify(['first-seen-info',1,key]));
 const namespace={version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1};
 const fromMs=Math.floor(NOW/300000)*300000;
 const page={version:1,generation:original.context.generation,lastSequence:original.lastSequence,
  after:key,checked:1,candidate:{key,id,revision,namespace,fromMs,prepared:false},eligibleForAlert:false};
 let reads=0,writes=0,change=false,source='stable';
 t.mock.method(service,'status',async()=>({result:{...original,novelty:{...original.novelty,rows:1}}}));
 t.mock.method(service,'selectNovelty',async req=>{
  reads++;
  assert.equal(req.after,null);
  assert.deepEqual(req.expectedState,{generation:page.generation,lastSequence:page.lastSequence});
  return {result:page};
 });
 t.mock.method(c,'windowQuality',()=>({readyForSeal:true}));
 t.mock.method(c.quality,'revision',()=>source);
 t.mock.method(service,'prepareNovelty',async req=>{
  writes++;
  assert.equal(req.revision,revision);
  if(change)source='lost';
  return {result:{id,status:'prepared',duplicate:writes>1,revision:1,evidenceRevision:revision,eligibleForAlert:false}};
 });

 let delivered=0,lookups=0,acks=0;
 const receipt={eventId:id,receiptId:firstSeenHash(JSON.stringify(['first-seen-receipt',id,revision,1])),epoch:1,outcome:'opened',duplicate:true};
 provider.firstSeenInfo=async()=>{
  delivered++;
  return {error:'security-core-worker-timeout',outcome:'unknown'};
 };
 provider.lookupFirstSeenInfo=async()=>{lookups++;return {result:receipt};};
 t.mock.method(service,'noveltyOffer',async()=>({result:{id,revision:1,evidence:{id,revision,ticketKey:key,generation:page.generation}}}));
 t.mock.method(service,'commitInfoReceipt',async req=>{
  acks++;
  assert.equal(req.id,id);
  assert.equal(req.outcome.receiptId,receipt.receiptId);
  assert.equal(req.outcome.duplicate,undefined);
  return {result:{id,status:'delivered',revision:2}};
 });
 assert.equal((await owner.prepareNextInfo()).state,'deferred');
 assert.equal(acks,0);
 const confirmed=await owner.prepareNextInfo();
 assert.equal(confirmed.state,'delivered');
 assert.equal(confirmed.duplicate,true);
 assert.equal(lookups,1);
 assert.equal(delivered,1);
 assert.equal(acks,1);
});

test('Info admission depends on literal opt-in plus a Core owner in continuous mode',async t=>{
 const key='ATLAS_SECURITY_FIRST_SEEN_INFO',base={ATLAS_SECURITY_FIRST_SEEN_ENABLED:'true'};
 assert.deepEqual(firstSeenEnvironment({[key]:'true'}),{enabled:false});
 for(const value of [undefined,'True','1','yes',true,'false']){
  const opts=firstSeenEnvironment({...base,[key]:value});
  assert.equal(Boolean(opts.infoEnabled),false);
 }
 const opted=firstSeenEnvironment({...base,[key]:'true'});
 assert.equal(opted.infoEnabled,true);
 const f=fixture(t,{infoEnabled:true,core:null});
 assert.equal(f.runtime.status().infoEnabled,false);
 assert.equal((await f.runtime.inspect()).result.infoEnabled,false);
 assert.equal((await f.runtime.capture.service.status()).result.novelty.rows,0);
});

test('operator restart has a separate expiring confirmation and forces a new generation with counted audit',async t=>{
 const core={controller:{running:null,scheduled:false},capture:{service:{stats:()=>({inFlight:0,queued:0})},queue:[]}};
 const f=fixture(t,{core,infoEnabled:true}),r=f.runtime;
 const first=await r.inspect();
 assert(first.result,JSON.stringify(first));
 assert.equal(first.result.canRestartInfo,false);
 const db=new DatabaseSync(f.file);
 try{db.exec('UPDATE novelty_state SET expired=4');}finally{db.close();}
 const inspect=async()=>{
  const read=await r.inspect();
  assert(read.result,JSON.stringify(read));
  return read.result;
 };
 const before=await inspect();
 assert.equal(before.novelty.expired,4);
 assert.equal(before.canRestartInfo,true);
 assert.equal(before.canReconcile,false);
 assert.equal((await r.reconcile(before.revision)).error,'security-first-seen-recovery-conflict');
 assert.equal((await r.reconcile(before.revision,{expiredTickets:3})).error,'security-first-seen-recovery-conflict');
 f.setNow(NOW+60001);
 assert.equal((await r.reconcile(before.revision,{expiredTickets:4})).error,'security-first-seen-recovery-conflict');
 const next=await inspect();
 const done=await r.reconcile(next.revision,{expiredTickets:4});
 assert(done.result,JSON.stringify(done));
 assert.equal(done.result.restartedInfo,true);
 assert.equal(done.result.generation,next.generation+1);
 assert.equal(done.result.expiredTickets,4);
 assert.equal(done.result.eligibleForAlert,false);
 const refreshed=await inspect();
 assert.equal(refreshed.canRestartInfo,false);
 assert.equal(refreshed.novelty.expired,0);
 assert.equal(refreshed.generation,next.generation+1);
 assert.equal((await r.reconcile(next.revision,{expiredTickets:4})).error,'security-first-seen-recovery-conflict');
 const record=(await r.recoveryAudit({before:null,limit:8})).result.items[0];
 assert.equal(record.expiredTickets,4);
 assert.equal(record.action,'restart-info');
 assert.equal(record.status,'applied');
 assert.equal(record.appliedGeneration,done.result.generation);
 assert.equal(r.status().buffer.reconciliationRequired,false);
});
