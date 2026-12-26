import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {AnalyticsStore} from '../server/analytics-store.js';
import {ClientCapture,createClientCapture} from '../server/client-history-capture.js';
import {Collector} from '../server/collector.js';
import {DNSPoller} from '../server/dns-poller.js';
const BASE=Date.UTC(2026,11,17,12,0,30),H=3600000,hour=Math.floor(BASE/H);
const assignment={version:1,revision:1,scope:'prepared-observed-source',segmentId:'lan',status:'assigned',reason:'configured-cidr',name:'LAN',color:'#123456'};
const destinations=['1.1.1.1','8.8.8.8'].map((ip,i)=>({ip,destination:{country:i?'Japan':'France',countryCode:i?'JP':'FR',geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture',organization:'Network '+i}}));
function fixture(t,{enabled=true,maxPending=400,available=()=>true,service,workerFault,deadlineMs=2000}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-client-pipeline-')),file=path.join(dir,'client-history.sqlite'),ledger=path.join(dir,'analytics.sqlite');let now=BASE,n=0,capture,store=new AnalyticsStore(ledger);
 function open(){capture=enabled?new ClientCapture({file,instance:'fixture',now:()=>now,maxPending,available,service,deadlineMs,workerUrl:workerFault?new URL('./client-history-worker-fixture.mjs',import.meta.url):undefined,enabled:true,segmentsEnabled:true,geographyEnabled:true,mode:'continuous'}):null;store.clientHistory=capture;}
 if(workerFault)fs.writeFileSync(file+'.fixture-mode',workerFault);open();
 t.after(async()=>{await capture?.close();store.close();fs.rmSync(dir,{recursive:true});});
 const entry=(name='event-'+(++n),at=now)=>({timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain:name+'.example',type:'A',status:'NOERROR',filtered:false,answer:destinations.map(d=>d.ip)});
 return {dir,file,ledger,get store(){return store;},get capture(){return capture;},entry,get now(){return now;},setNow:value=>now=value,
  put({mode='live',at=now,name,filtered=false}={}){const p={...entry(name,at),filtered};store.commitPage('fixture',[p],{newScan:true,scan:null,coverageWindow:{mode}});return store.pending(1000).find(row=>row.entry.domain===p.domain)?.id;},
  complete(id,lookups=destinations,meta=assignment,inferred=false){return store.completeBatch([{id,lookups,segmentAssignment:meta,inferred}]);},
  async flush(){await capture.idle();capture.tickRequested=true;capture.forceTick=true;await capture.drain();},
  read(){return capture.service.readHours(hour,hour+1);},
  async reopen({resetLedger=false}={}){await capture.close();store.close();if(resetLedger)for(const suffix of ['','-wal','-shm'])fs.rmSync(ledger+suffix,{force:true});store=new AnalyticsStore(ledger);open();}
 };
}
const count=value=>value.result.hours.flatMap(h=>h.patterns).reduce((n,r)=>n+r.count,0);
test('both gates are strict; postcommit callbacks return before worker startup',async t=>{
 for(const opts of [{},{enabled:'true'},{enabled:true,mode:'live-only'}])assert.equal(createClientCapture(opts),null);
 const f=fixture(t),id=f.put();assert.equal(f.capture.pending.size,1);assert.equal(f.capture.service.stats().starts,0);assert.deepEqual(f.complete(id),[id]);assert.equal(f.capture.service.stats().starts,0);assert.equal(f.capture.pending.size,0);await f.flush();assert.equal(count(await f.read()),1);
});
test('raw and enrichment rollbacks never publish; successful retry counts once',async t=>{
 const f=fixture(t);f.store.db.exec("CREATE TRIGGER fail_raw BEFORE INSERT ON dns_events BEGIN SELECT RAISE(ABORT,'raw rollback');END");assert.throws(()=>f.put(),/raw rollback/);assert.equal(f.capture.pending.size,0);f.store.db.exec('DROP TRIGGER fail_raw');const id=f.put();
 f.store.db.exec("CREATE TRIGGER fail_enrich BEFORE UPDATE OF enriched ON dns_events BEGIN SELECT RAISE(ABORT,'enrich rollback');END");assert.throws(()=>f.complete(id),/enrich rollback/);assert.equal(f.capture.pending.size,1);assert.equal(f.capture.queue.length,0);f.store.db.exec('DROP TRIGGER fail_enrich');f.complete(id);assert.deepEqual(f.complete(id),[]);await f.flush();assert.equal(count(await f.read()),1);
});
test('postcommit callback exceptions preserve M0 success and mark historical coverage unavailable',async t=>{
 const f=fixture(t);f.capture.admit=()=>{throw Error('enqueue fixture');};const id=f.put();assert.equal(f.store.counts().events,1);assert.deepEqual(f.complete(id),[id]);await f.flush();assert.equal((await f.read()).error,'client-history-incomplete-hour');
 const g=fixture(t),second=g.put();g.capture.record=()=>{throw Error('record fixture');};assert.deepEqual(g.complete(second),[second]);assert.equal(g.store.pendingEvents,0);await g.flush();assert.equal((await g.read()).error,'client-history-incomplete-hour');
});
test('same ledger row ID after ledger recreation uses a new projection ticket, not a duplicate',async t=>{
 const f=fixture(t),id=f.put();assert.equal(id,1);f.complete(id);await f.flush();await f.reopen({resetLedger:true});f.setNow(BASE+1000);const reused=f.put();assert.equal(reused,1);f.complete(reused);await f.flush();assert.equal(count(await f.read()),2);assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,3);
});
test('backfill, unknown, pre-start events, repeated delivery and ghost lookup addresses never replay',async t=>{
 const f=fixture(t);for(const mode of ['backfill','unknown'])f.complete(f.put({mode}));f.complete(f.put({at:BASE-1}));assert.equal(f.capture.service.stats().starts,0);
 const id=f.put();f.complete(id,[...destinations,{ip:'9.9.9.9',destination:{countryCode:'IT',geoSource:'Ghost',asn:65000}}]);f.complete(id);await f.flush();const value=await f.read();assert.equal(count(value),1);const p=value.result.hours[0].patterns[0].pattern;assert.deepEqual(p.network.destinations.map(d=>d.countryCode).sort(),['FR','JP']);assert.equal(p.network.client,null);assert.equal(p.network.domain,null);
});
test('assignment is copied before queueing; unavailable segmentation stays null',async t=>{
 const f=fixture(t),meta={...assignment};f.complete(f.put(),destinations,meta);meta.name='Mutated';await f.flush();assert.equal((await f.read()).result.hours[0].patterns[0].pattern.assignment.name,'LAN');
 const g=fixture(t);g.complete(g.put(),destinations,null);await g.flush();assert.equal((await g.read()).result.hours[0].patterns[0].pattern.assignment,null);
});
test('bounded admissions and overfull enrichment batch mark loss without losing M0 rows',async t=>{
 const f=fixture(t,{maxPending:2});for(let i=0;i<3;i++)f.put();assert.equal(f.capture.pending.size,2);assert.equal(f.capture.stats().dropped,1);f.store.completeBatch(f.store.pending().map(r=>({id:r.id,lookups:destinations,segmentAssignment:assignment})));await f.flush();assert.equal(f.store.pendingEvents,0);assert.equal((await f.read()).error,'client-history-incomplete-hour');
 const g=fixture(t),entries=Array.from({length:300},(_,i)=>g.entry('burst-'+i));g.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});g.store.completeBatch(g.store.pending(400).map(r=>({id:r.id,lookups:destinations,segmentAssignment:assignment})));assert(g.capture.queue.length<=256);assert(g.capture.bytes<=1024*1024);assert(g.capture.stats().dropped>0);await g.flush();assert.equal(g.store.counts().events,300);assert.equal(g.store.pendingEvents,0);assert.equal((await g.read()).error,'client-history-incomplete-hour');
});
test('ordinary 250-event batch fits admission and queue budgets without loss',async t=>{
 const f=fixture(t),entries=Array.from({length:250},(_,i)=>f.entry('normal-'+i));f.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});f.store.completeBatch(f.store.pending(300).map(r=>({id:r.id,lookups:destinations,segmentAssignment:assignment})));assert.equal(f.capture.stats().dropped,0);await f.flush();assert.equal(count(await f.read()),250);assert.equal(f.capture.stats().workerSkipped,0);assert.equal(f.capture.stats().dropped,0);const first=await f.capture.close();assert.deepEqual(await f.capture.close(),first);
});
test('large recent backfill batch creates neither capture loss nor a historical database',async t=>{
 const f=fixture(t),entries=Array.from({length:300},(_,i)=>f.entry('backfill-'+i));f.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'backfill'}});f.store.completeBatch(f.store.pending(400).map(r=>({id:r.id,lookups:destinations,segmentAssignment:assignment})));await f.capture.idle();assert.equal(f.capture.stats().dropped,0);assert.equal(f.capture.stats().accepted,0);assert.equal(f.capture.service.stats().starts,0);assert.equal(fs.existsSync(f.file),false);
});
test('root and IDN domains preserve observed tuples; inferred/private and unknown filtering remain explicit',async t=>{
 const f=fixture(t);function put(domain,answer,filtered=false){const entry={...f.entry(),domain,answer,filtered};f.store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}});return f.store.pending(400).find(row=>row.entry.domain===domain).id;}
 f.complete(put('.',destinations.map(d=>d.ip)),[{...destinations[0],destination:{...destinations[0].destination,geoSource:null}},destinations[1]]);
 f.complete(put('BÜCHER.Example.',destinations.map(d=>d.ip)),destinations,assignment,true);
 f.complete(put('private.home',['10.0.0.1'],null),[{ip:'10.0.0.1',destination:{countryCode:'FR',geoSource:'Fixture',asn:64500}}]);await f.flush();const value=await f.read();assert.equal(count(value),3);const patterns=value.result.hours[0].patterns.map(r=>r.pattern),root=patterns.find(p=>p.domain==='.');assert(root);assert(root.network.destinations.some(d=>d.countryCode===null&&d.asn===64500&&d.asnSource==='ASN fixture'));const idn=patterns.find(p=>p.domain==='xn--bcher-kva.example');assert.equal(idn.network.inferredAnswers,2);assert.equal(idn.network.destinations.length,0);const local=patterns.find(p=>p.domain==='private.home');assert.equal(local.network.privateAnswers,1);assert.equal(local.network.localDomain,true);assert.equal(local.filteringKnown,false);
});
test('delayed admitted events and pending pruning are explicit losses',async t=>{
 const f=fixture(t),id=f.put();f.setNow(BASE+180000);f.complete(id);await f.flush();assert.equal(f.capture.stats().accepted,0);assert.equal((await f.read()).error,'client-history-incomplete-hour');
 const g=fixture(t);g.put();g.store.prune({rawDays:1,rollupDays:7,pruningEnabled:true},BASE+10*86400000);assert.equal(g.capture.pending.size,0);await g.flush();assert.equal((await g.read()).error,'client-history-incomplete-hour');
});
test('pressure retains a bounded queue and expired recovery refuses a stale prefix',async t=>{
 let healthy=false;const f=fixture(t,{available:()=>healthy});f.complete(f.put());await f.capture.idle();assert.equal(f.capture.service.stats().starts,0);assert.equal(f.capture.queue.length,1);healthy=true;f.setNow(BASE+180000);f.capture.flushClosed();await f.capture.idle();assert.equal(f.capture.stats().accepted,0);assert.equal((await f.read()).error,'client-history-incomplete-hour');
});
test('unsupported future-hour input is excluded before admission; expiry inside RPC becomes an explicit loss',async t=>{
 const f=fixture(t);f.setNow((hour+1)*H-500);f.complete(f.put({at:(hour+1)*H+500}));await f.capture.idle();assert.equal(f.capture.service.stats().starts,0);assert.equal(f.capture.stats().ignored,1);
 const g=fixture(t),ingest=g.capture.service.ingest.bind(g.capture.service);let delayed=false;g.capture.service.ingest=(events,...args)=>{if(events.length&&!delayed){delayed=true;g.setNow(BASE+180000);}return ingest(events,...args);};g.complete(g.put());await g.flush();assert.equal(g.capture.stats().workerIgnored,1);assert.equal(g.capture.stats().accepted,0);assert.equal((await g.read()).error,'client-history-incomplete-hour');
});
test('collector/poller off/on preserve upstream requests, enrichment, Homepage, raw rollups and legacy frames headlessly',async t=>{
 async function run(enabled,mixed=false){const f=fixture(t,{enabled});let requests=0,lookups=0,resolutions=0,classifications=0;const frames=[];
  const client={async getQueryLogPage(){requests++;return {entries:requests===1?[]:[f.entry('live',BASE+1000),...(mixed?[{...f.entry('unsupported',BASE+1000),client:'non-ip.fixture'}]:[])],oldest:''};},async resolveCNAME(){resolutions++;return [];}};
  const settings={snapshot:()=>({revision:1,config:{segments:[{id:'lan',name:'LAN',color:'#123456'}]}}),classify:()=>{classifications++;return {segmentId:'lan',status:'assigned',reason:'configured-cidr'};}};
  const collector=new Collector(client,f.store,{instance:'fixture'}),geo={getSource:()=>({}),async lookup(ip){lookups++;return destinations.find(d=>d.ip===ip).destination;}};
  const poller=new DNSPoller(client,geo,{inferDnsAnswers:false,liveFiltersEnabled:false,segmentSettings:settings},null,collector,f.store);poller.broadcast=frame=>frames.push(frame);
  await collector.poll(BASE);f.setNow(BASE+1000);await collector.poll(BASE+1000);await poller.drainEnrichment();if(enabled){await f.flush();assert.equal(count(await f.read()),1);}else assert(!fs.existsSync(f.file));
  assert.equal(classifications,enabled?(mixed?2:1):0);if(enabled&&mixed){assert.equal(f.capture.stats().unassociableSourceQueries,1);assert.deepEqual((await f.read()).result.sourceCoverage.exclusionHours,[hour]);}assert(frames.every(frame=>!Object.hasOwn(frame,'segmentAssignment')&&!Object.hasOwn(frame,'queryBatch')));await collector.close();return {requests,lookups,resolutions,frames,homepage:f.store.snapshot(BASE+60000),countries:f.store.db.prepare('SELECT * FROM country_rollups ORDER BY country').all(),events:f.store.counts().events};
 }
 const off=await run(false);assert.deepEqual([off.requests,off.lookups,off.resolutions],[2,2,0]);assert.deepEqual(await run(true),off);const mixedOff=await run(false,true);assert.deepEqual([mixedOff.requests,mixedOff.lookups,mixedOff.resolutions],[2,4,0]);assert.deepEqual(await run(true,true),mixedOff);
});
test('non-IP source through real ledger enrichment persists anonymous coverage without inventing a client',async t=>{
 const f=fixture(t),raw={...f.entry('unassociable'),client:'named-fixture-source'};f.store.commitPage('fixture',[raw],{newScan:true,scan:null,coverageWindow:{mode:'live'}});const id=f.store.pending()[0].id;assert.deepEqual(f.complete(id),[id]);await f.flush();assert.equal(f.store.counts().events,1);assert.equal(f.store.pendingEvents,0);assert.equal(f.store.snapshot(BASE+60000).topCountryHits,1);assert.equal(f.capture.stats().unassociableSourceQueries,1);const excluded=await f.read();assert(!excluded.error,excluded.error);assert.deepEqual(excluded.result.sourceCoverage.exclusionHours,[hour]);assert.equal(excluded.result.sourceCoverage.excludedQueries,null);assert.equal(excluded.result.hours.length,1);assert.equal(excluded.result.hours[0].patterns.length,0);
 const reader=new DatabaseSync(f.file,{readOnly:true});try{for(const table of ['clients','client_hours','first_seen'])assert.equal(reader.prepare('SELECT count(*) n FROM '+table).get().n,0);}finally{reader.close();}await f.reopen();assert.equal(f.capture.stats().unassociableSourceQueries,0);assert.deepEqual((await f.read()).result.sourceCoverage.exclusionHours,[hour]);
});
test('assignment is captured before GeoIP await; optional classifier failure leaves M0 writable and client segment unavailable',async t=>{
 const f=fixture(t);let revision=1,release;const waiting=new Promise(r=>release=r),settings={snapshot:()=>({revision,config:{segments:[{id:'lan',name:'LAN',color:'#123456'}]}}),classify:()=>({segmentId:'lan',status:'assigned',reason:'configured-cidr'})};
 const geo={getSource:()=>({}),async lookup(ip){await waiting;return destinations.find(d=>d.ip===ip).destination;}},poller=new DNSPoller({},geo,{inferDnsAnswers:false,segmentSettings:settings,liveFiltersEnabled:false},null,null,f.store);
 const id=f.put(),pending=f.store.pending().find(r=>r.id===id),prepared=poller.prepareDNSEntry(pending.entry);revision=2;release();const result=await prepared;assert.equal(result.segmentAssignment.revision,1);f.store.completeBatch([{id,...result}]);await f.flush();assert.equal(count(await f.read()),1);
 const g=fixture(t),bad=new DNSPoller({},geo,{inferDnsAnswers:false,segmentSettings:{snapshot(){throw Error('classifier fixture');}}},null,null,g.store),other=g.put();const p=await bad.prepareDNSEntry(g.store.pending()[0].entry);assert.deepEqual(g.store.completeBatch([{id:other,...p}]),[other]);await g.flush();assert.equal((await g.read()).result.hours[0].patterns[0].pattern.assignment,null);
});

test('lost reservation ACK burns the durable block, never replays or drops an unsubmitted query',async t=>{
 const f=fixture(t,{workerFault:'lost-reserve-ack',deadlineMs:500});f.complete(f.put());await f.capture.idle();assert.equal(f.capture.service.stats().uncertainWrites,true);assert.equal(f.capture.queue.length,1);assert.equal(f.capture.stats().accepted,0);
 // Explicit later maintenance retry uses a new block after the failed worker actually exits.
 const end=Date.now()+2000;while(f.capture.service.stats().workerAlive&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(f.capture.service.stats().workerAlive,false);
 fs.writeFileSync(f.file+'.fixture-mode','normal');await f.flush();assert.equal(count(await f.read()),1);const saved=await f.capture.service.loadHour(hour);assert.deepEqual(saved.result.receipts,[[65537,65537]]);
});
test('lost anonymous-marker ACK is not replayed or presented as complete coverage',async t=>{
 const f=fixture(t,{workerFault:'lost-source-ack',deadlineMs:500}),raw={...f.entry('excluded-ack'),client:'unsupported.fixture'};f.store.commitPage('fixture',[raw],{newScan:true,scan:null,coverageWindow:{mode:'live'}});f.complete(f.store.pending()[0].id);await f.capture.idle();assert.equal(f.capture.queue.length,0);assert.equal(f.capture.stats().uncertain,1);
 const end=Date.now()+2000;while(f.capture.service.stats().workerAlive&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(f.capture.service.stats().workerAlive,false);fs.writeFileSync(f.file+'.fixture-mode','normal');await f.flush();assert.equal((await f.read()).error,'client-history-incomplete-hour');assert.equal(f.store.counts().events,1);assert.equal(f.store.pendingEvents,0);
});

test('lost ingest ACK is not reticketed; explicit loss prevents a partial historical result',async t=>{
 const f=fixture(t,{workerFault:'lost-ingest-ack',deadlineMs:500});f.complete(f.put());await f.capture.idle();assert.equal(f.capture.queue.length,0);assert.equal(f.capture.stats().uncertain,1);
 const end=Date.now()+2000;while(f.capture.service.stats().workerAlive&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(f.capture.service.stats().workerAlive,false);fs.writeFileSync(f.file+'.fixture-mode','normal');await f.flush();assert.equal((await f.read()).error,'client-history-incomplete-hour');assert.equal(f.store.counts().events,1);assert.equal(f.store.pendingEvents,0);
});
test('a stalled real historical read cannot block M0; queued unsent capture resumes only after exit',async t=>{
 const f=fixture(t,{workerFault:'read-stall',deadlineMs:500});const reading=f.capture.service.readClientHours('192.0.2.1',hour,hour+1);const end=Date.now()+1500;while(!fs.existsSync(f.file+'.read')&&Date.now()<end)await new Promise(r=>setTimeout(r,5));assert.equal(fs.readFileSync(f.file+'.read','utf8'),'entered');const id=f.put();assert.deepEqual(f.complete(id),[id]);assert.equal(f.store.pendingEvents,0);assert.equal(f.store.counts().events,1);const result=await reading;assert.equal(result.error,'client-history-worker-timeout');await f.capture.idle();const exitDeadline=Date.now()+2000;while(f.capture.service.stats().workerAlive&&Date.now()<exitDeadline)await new Promise(r=>setTimeout(r,5));assert.equal(f.capture.service.stats().workerAlive,false);assert.equal(f.capture.queue.length,1);fs.writeFileSync(f.file+'.fixture-mode','normal');await f.flush();assert.equal(f.capture.stats().accepted,1);assert.equal(count(await f.read()),1);
});
test('actual process death between M0 commit and enqueue leaves raw data durable without historical replay',async t=>{
 const f=fixture(t);f.complete(f.put());await f.flush();await f.capture.close();
 const raw=f.entry('crash'),marker=path.join(f.dir,'postcommit.marker');const source="import fs from 'node:fs';import {AnalyticsStore} from "+JSON.stringify(new URL('../server/analytics-store.js',import.meta.url).href)+";const s=new AnalyticsStore("+JSON.stringify(f.ledger)+");s.clientHistory={instance:'fixture',maxPending:1,admit(){fs.writeFileSync("+JSON.stringify(marker)+",'committed');process.kill(process.pid,'SIGKILL');}};const entry="+JSON.stringify(raw)+";entry.timestamp=new Date(entry.timestamp);s.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}});";
 const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','pipe','pipe']});let errors='';child.stderr.on('data',v=>errors+=v);const [exit,signal]=await once(child,'exit');assert.equal(fs.readFileSync(marker,'utf8'),'committed');assert(exit!==0||signal,errors);
 f.setNow(BASE+1000);await f.reopen();assert.equal(f.store.counts().events,2);const pending=f.store.pending();assert.equal(pending.length,1);f.complete(pending[0].id);await f.flush();const result=await f.read();assert.equal(count(result),1);assert.equal(result.result.coverage,'gapped');assert.equal(result.result.upstreamComplete,false);
});
