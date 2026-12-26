import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AnalyticsStore } from '../server/analytics-store.js';
import { NetworkCapture, createNetworkCapture } from '../server/network-history-capture.js';
import { Collector } from '../server/collector.js';
import { DNSPoller } from '../server/dns-poller.js';
const BASE=Date.UTC(2026,11,13,12),H=3600000;
async function until(check){const end=Date.now()+6000;while(!check()){if(Date.now()>end)throw Error('Synthetic worker did not reach expected state');await new Promise(r=>setTimeout(r,5));}}
const destinations=['1.1.1.1','8.8.8.8','9.9.9.9'].map((ip,i)=>({ip,destination:{country:i===2?'Japan':'France',countryCode:i===2?'JP':'FR',geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture',organization:'Network '+i}}));
function fixture(t,{enabled=true,maxPending=100,available=()=>true,limits={},workerFault,deadlineMs=2000}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-capture-')),file=path.join(dir,(workerFault??'network-history')+'.sqlite');
 let now=BASE,n=0,capture;const store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
 const open=()=>{capture=enabled?new NetworkCapture({file,instance:'fixture',now:()=>now,maxPending,available,limits,deadlineMs,workerUrl:workerFault?new URL('./network-capture-fault-worker.mjs',import.meta.url):undefined,enabled:true,geographyEnabled:true,mode:'continuous'}):null;store.networkHistory=capture;};
 open();t.after(async()=>{await capture?.close();store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 const entry=(id='event-'+(++n),at=now)=>({timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain:id+'.example',type:'A',status:'NOERROR',filtered:false,answer:destinations.map(d=>d.ip)});
 return {dir,file,store,get capture(){return capture;},entry,setNow:value=>now=value,get now(){return now;},
 put({mode='live',at=now,filtered=false,name}={}){const p={...entry(name,at),filtered};store.commitPage('fixture',[p],{newScan:true,scan:null,coverageWindow:{mode}});return store.pending().find(row=>row.entry.domain===p.domain)?.id;},
 async flush(){capture?.flushClosed();await capture?.idle();},
 async read(filters={}){const value=await capture.service.read({instance:'fixture',fromMs:BASE,toMs:BASE+H,...filters});assert(value.result,JSON.stringify(value));return value.result;},
 async reopen(){await capture.close();open();}
 };
}
test('factory stays off and post-commit callbacks return before worker startup',async t=>{
 assert.equal(createNetworkCapture({enabled:false}),null);assert.equal(createNetworkCapture({enabled:'true',geographyEnabled:true,mode:'continuous'}),null);
 const f=fixture(t),id=f.put();assert.equal(f.capture.pending.size,1);assert.equal(f.capture.service.stats().starts,0);
 assert(f.store.complete(id,destinations));assert.equal(f.capture.service.stats().starts,0);assert.equal(f.capture.pending.size,0);
 await f.capture.idle();assert.equal(f.capture.stats().accepted,1);await f.flush();f.setNow(BASE+H);
 const data=await f.read({country:'FR',asn:64500});assert.equal(data.matchedQueries,1);assert.equal(data.rows[0].query.destinations.length,1);
 assert.equal((await f.read({country:'FR',asn:64502})).matchedQueries,0);
});
test('raw/enrichment rollback cannot publish and successful retry counts once',async t=>{
 const f=fixture(t);f.store.db.exec("CREATE TRIGGER fail_raw BEFORE INSERT ON dns_events BEGIN SELECT RAISE(ABORT,'raw rollback');END");
 assert.throws(()=>f.put(),/raw rollback/);assert.equal(f.capture.pending.size,0);assert.equal(f.capture.service.stats().starts,0);
 f.store.db.exec('DROP TRIGGER fail_raw');const id=f.put();
 f.store.db.exec("CREATE TRIGGER fail_enrich BEFORE UPDATE OF enriched ON dns_events BEGIN SELECT RAISE(ABORT,'enrich rollback');END");
 assert.throws(()=>f.store.complete(id,destinations),/enrich rollback/);assert.equal(f.capture.pending.size,1);assert.equal(f.capture.stats().queued,0);
 f.store.db.exec('DROP TRIGGER fail_enrich');assert(f.store.complete(id,destinations));assert.equal(f.store.complete(id,destinations),false);
 await f.capture.idle();await f.flush();f.setNow(BASE+H);assert.equal((await f.read()).matchedQueries,1);
});
test('restart seeds durable counters; backfill, unknown, old IDs and ghost lookup addresses never replay',async t=>{
 const f=fixture(t);const first=f.put();f.store.complete(first,destinations);await f.capture.idle();await f.flush();await f.reopen();
 f.setNow(BASE+1000);for(const mode of ['backfill','unknown']){const id=f.put({mode});f.store.complete(id,destinations);}
 const next=f.put();f.store.complete(next,[...destinations,{ip:'4.4.4.4',destination:{countryCode:'IT',geoSource:'Ghost',asn:65000,asnSource:'Ghost'}}]);
 await f.capture.idle();f.setNow(BASE+60000);await f.flush();f.setNow(BASE+H);
 assert.equal((await f.read()).matchedQueries,2);assert.equal((await f.read({asn:65000})).matchedQueries,0);
 assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,3);
});
test('admission/queue caps record coverage loss and pending pruning prevents row-ID reuse',async t=>{
 const f=fixture(t,{maxPending:1});const entries=[f.entry('one'),f.entry('two'),f.entry('three')];
 f.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 assert.equal(f.capture.pending.size,1);assert.equal(f.capture.stats().dropped,2);
 for(const row of f.store.pending())f.store.complete(row.id,destinations);
 await f.capture.idle();await f.flush();f.setNow(BASE+H);const data=await f.read();assert.equal(data.matchedQueries,1);assert.equal(data.coverage,'gapped');
 f.setNow(BASE+H+1000);const id=f.put();assert.equal(f.capture.pending.size,1);
 f.store.prune({rawDays:1,rollupDays:7,pruningEnabled:true},BASE+10*86400000);
 assert.equal(f.capture.pending.size,0);assert.equal(f.store.complete(id,destinations),false);
});
test('pressure drops are reported, then recovery flushes a gap without adding data',async t=>{
 let healthy=false;const f=fixture(t,{available:()=>healthy});const id=f.put();f.store.complete(id,destinations);await f.capture.idle();
 assert.equal(f.capture.stats().accepted,0);assert.equal(f.capture.stats().dropped,1);
 healthy=true;f.setNow(BASE+60000);await f.flush();f.setNow(BASE+H);const data=await f.read();assert.equal(data.matchedQueries,0);assert.equal(data.coverage,'gapped');
});
test('ASN source is independent; blocked/inferred/private evidence cannot create network hits',async t=>{
 const f=fixture(t),id=f.put();f.store.complete(id,[{...destinations[0],destination:{...destinations[0].destination,geoSource:null}}]);
 const blocked=f.put({filtered:true});f.store.complete(blocked,destinations);
 const inferred=f.put();f.store.complete(inferred,destinations,true);
 const p={...f.entry('private'),answer:['10.0.0.1']};f.store.commitPage('fixture',[p],{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 const privateId=f.store.pending().find(row=>row.entry.domain===p.domain).id;f.store.complete(privateId,[{ip:'10.0.0.1',destination:{countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'Fixture'}}]);await f.capture.idle();await f.flush();f.setNow(BASE+H);
 assert.equal((await f.read({asn:64500})).matchedQueries,1);assert.equal((await f.read({country:'FR'})).matchedQueries,0);
});
test('projection exceptions never report a committed M0 transaction as failed',t=>{
 const f=fixture(t,{enabled:false});f.store.networkHistory={instance:'fixture',maxPending:1,pending:new Map(),admit(){throw Error('fixture');}};
 const p=f.entry();assert.equal(f.store.commitPage('fixture',[p],{newScan:true,scan:null,coverageWindow:{mode:'live'}}),1);
 assert.equal(f.store.counts().events,1);assert.equal(f.store.networkHistory.failed,true);f.store.networkHistory=null;
});
test('collector/poller off/on preserve upstream pages, lookups, no resolution, Homepage and raw rollups',async t=>{
 async function run(enabled){
  const f=fixture(t,{enabled});let requests=0,lookups=0,resolutions=0;
  const client={async getQueryLogPage(){requests++;return {entries:requests===1?[]:[f.entry('live',BASE+1000)],oldest:''};},async resolveCNAME(){resolutions++;return [];}};
  const collector=new Collector(client,f.store,{instance:'fixture'}),geo={getSource:()=>({}),async lookup(ip){lookups++;return destinations.find(d=>d.ip===ip).destination;}};
  const poller=new DNSPoller(client,geo,{inferDnsAnswers:false},null,collector,f.store);poller.broadcast=()=>{};
  await collector.poll(BASE);f.setNow(BASE+1000);await collector.poll(BASE+1000);await poller.drainEnrichment();
  if(enabled){await f.capture.idle();await f.flush();f.setNow(BASE+H);assert.equal((await f.read()).matchedQueries,1);}
  else assert(!fs.existsSync(f.file));
  await collector.close();return {requests,lookups,resolutions,homepage:f.store.snapshot(BASE+60000),countries:f.store.db.prepare('SELECT * FROM country_rollups ORDER BY country').all()};
 }
 const off=await run(false);assert.deepEqual([off.requests,off.lookups,off.resolutions],[2,3,0]);assert.deepEqual(await run(true),off);
});

test('main event queue is bounded and losses remain explicit while all M0 rows commit',async t=>{
 const f=fixture(t,{maxPending:400}),entries=Array.from({length:300},(_,i)=>f.entry('burst-'+i));
 f.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 f.store.completeBatch(f.store.pending(400).map(row=>({id:row.id,lookups:destinations})));
 assert.equal(f.store.pendingEvents,0);assert(f.capture.stats().queued<=256);assert(f.capture.stats().queuedBytes<=1024*1024);assert(f.capture.stats().dropped>0);
 await f.capture.idle();await f.flush();f.setNow(BASE+H);const data=await f.read();
 assert.equal(data.matchedQueries,f.capture.stats().accepted);assert.equal(data.coverage,'gapped');assert.equal(f.store.counts().events,300);
});
test('worker pattern cap refuses the whole hour and delayed enrichment reports a gap',async t=>{
 const f=fixture(t,{limits:{hourPatterns:1}});const one=f.put(),two=f.put();f.store.complete(one,destinations);
 f.store.complete(two,[{...destinations[0],destination:{...destinations[0].destination,asn:65000}}]);
 await f.capture.idle();await f.flush();f.setNow(BASE+H);
 const value=await f.capture.service.read({instance:'fixture',fromMs:BASE,toMs:BASE+H});assert.equal(value.error,'network-history-incomplete');
 const g=fixture(t);const id=g.put();g.setNow(BASE+180000);g.store.complete(id,destinations);await g.capture.idle();await g.flush();g.setNow(BASE+H);
 assert.equal((await g.read()).coverage,'gapped');assert.equal(g.capture.stats().accepted,0);
});

test('one full 250-event enrichment batch fits without routine backpressure loss',async t=>{
 const f=fixture(t,{maxPending:400}),entries=Array.from({length:250},(_,i)=>f.entry('normal-'+i));
 f.store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 f.store.completeBatch(f.store.pending(300).map(row=>({id:row.id,lookups:destinations})));
 assert.equal(f.capture.stats().dropped,0);await f.capture.idle();await f.flush();f.setNow(BASE+H);
 assert.equal((await f.read()).matchedQueries,250);assert.equal(f.capture.stats().dropped,0);
 const first=await f.capture.close();assert.deepEqual(await f.capture.close(),first);
});


test('M0 commits a complete enrichment batch while real worker analytics waits; capture resumes once',async t=>{
 const f=fixture(t,{workerFault:'barrier-rank',deadlineMs:5000,maxPending:300});
 const id=f.put();f.store.complete(id,destinations);await f.capture.idle();await f.flush();f.setNow(BASE+H);
 const groups=[{id:'fixture',name:'Fixture',asns:[64500,64501,64502]}];
 let settled=false;const reading=f.capture.service.rank({instance:'fixture',fromMs:BASE,toMs:BASE+H},groups).finally(()=>{settled=true;});
 await until(()=>fs.existsSync(f.file+'.entered'));
 try{
  const batch=Array.from({length:250},(_,i)=>f.entry('concurrent-'+i));
  f.store.commitPage('fixture',batch,{newScan:true,scan:null,coverageWindow:{mode:'live'}});
  f.store.completeBatch(f.store.pending(250).map(row=>({id:row.id,lookups:destinations})));
  assert.equal(f.store.counts().events,251);assert.equal(f.store.pendingEvents,0);assert.equal(settled,false);
  assert.equal(f.capture.stats().queued,250);assert.equal(f.capture.stats().dropped,0);
 }finally{fs.writeFileSync(f.file+'.release','release bounded fixture');}
 assert.equal((await reading).result.providers[0].hits,1);
 await f.capture.idle();await f.flush();assert.equal(f.capture.stats().accepted,251);assert.equal(f.capture.stats().dropped,0);
 f.setNow(BASE+2*H);const ranked=await f.capture.service.rank({instance:'fixture',fromMs:BASE,toMs:BASE+2*H},groups);
 assert.equal(ranked.result.providers[0].hits,251);assert.equal(ranked.result.matchedQueries,251);
 assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,3);
});

test('analytics timeout loses dirty RAM conservatively, drops queued capture without replay and preserves M0',async t=>{
 const f=fixture(t,{workerFault:'stall-rank',deadlineMs:1000});
 let id=f.put();f.store.complete(id,destinations);await f.capture.idle();await f.flush();
 f.setNow(BASE+1000);id=f.put();f.store.complete(id,destinations);await f.capture.idle();
 assert.equal(f.capture.stats().accepted,2);f.setNow(BASE+H);
 const reading=f.capture.service.rank({instance:'fixture',fromMs:BASE,toMs:BASE+H});
 await until(()=>fs.existsSync(f.file+'.entered'));
 id=f.put();f.store.complete(id,destinations);
 await f.capture.idle();const failed=await reading;assert.equal(failed.error,'network-history-worker-timeout');assert.equal(failed.outcome,'failed');
 await until(()=>f.capture.service.stats().state==='idle');
 assert.equal(f.capture.service.stats().starts,1);assert.equal(f.capture.stats().dropped,1);assert.equal(f.capture.stats().queued,0);
 assert.equal(f.store.counts().events,3);assert.equal(f.store.pendingEvents,0);assert.equal(f.capture.stats().failedSinceStart,true);
 f.setNow(BASE+H+60000);await f.flush();assert.equal(f.capture.service.stats().starts,2);
 const durable=await f.read();assert.equal(durable.matchedQueries,1);assert.equal(durable.coverage,'gapped');
 id=f.put();f.store.complete(id,destinations);assert.equal(f.store.complete(id,destinations),false);
 await f.capture.idle();f.setNow(BASE+H+120000);await f.flush();f.setNow(BASE+2*H);
 const recovered=await f.read({toMs:BASE+2*H});assert.equal(recovered.matchedQueries,2);assert.equal(recovered.coverage,'gapped');
 assert.equal(f.store.counts().events,4);assert.equal(f.store.db.prepare('SELECT sum(hits) n FROM country_rollups').get().n,8);
});

test('lost ingest ACK after pending commit is unknown, never retried, and later explicit capture recovers',async t=>{
 const f=fixture(t,{workerFault:'lost-ingest'}),id=f.put();
 f.store.complete(id,destinations);await f.capture.idle();await until(()=>f.capture.service.stats().state==='idle');
 assert.equal(f.capture.stats().uncertain,1);assert.equal(f.capture.stats().accepted,0);assert.equal(f.capture.stats().dropped,0);
 assert.equal(f.store.counts().events,1);assert.equal(f.store.pendingEvents,0);assert.equal(f.store.complete(id,destinations),false);
 assert.equal(f.capture.service.stats().starts,1);
 f.setNow(BASE+60000);await f.flush();assert.equal(f.capture.service.stats().starts,2);f.setNow(BASE+H);
 assert.equal((await f.read()).matchedQueries,0);assert.equal((await f.read()).coverage,'gapped');
 const next=f.put();f.store.complete(next,destinations);await f.capture.idle();await f.flush();f.setNow(BASE+2*H);
 const result=await f.read({toMs:BASE+2*H});assert.equal(result.matchedQueries,1);assert.equal(result.coverage,'gapped');
 assert.equal(f.store.counts().events,2);assert.equal(f.capture.stats().uncertain,1);
});
