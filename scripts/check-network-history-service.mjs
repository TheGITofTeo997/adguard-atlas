import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNetworkHistoryService } from '../server/network-history-service.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { encodeNetworkPacket, decodeNetworkPacket } from '../server/network-history-protocol.js';
const BASE=Date.UTC(2026,11,13,12),H=3600000;
const pattern=canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'Fixture'}]});
function fixture(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-worker-'));
 const workerMode=options.workerUrl?.searchParams.get('mode');
 const file=path.join(dir,(workerMode??'network-history')+'.sqlite');
 const service=createNetworkHistoryService({file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>BASE+H,...options});
 t.after(async()=>{await service.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 return {service,file};
}
const fake=mode=>new URL('./network-history-worker-fixture.mjs?mode='+mode,import.meta.url);
const idle=async service=>{const end=Date.now()+3000;while(service.stats().state==='stopping'){if(Date.now()>end)throw Error('Worker did not exit');await new Promise(r=>setTimeout(r,5));}};
test('packet codec bounds strings, arrays, cycles and byte count before dispatch',()=>{
 const value={entries:[{pattern,count:2}]};assert.deepEqual(decodeNetworkPacket(encodeNetworkPacket(value)),value);
 for(const input of [{text:'x'.repeat(1025)},{rows:Array(2049).fill(1)},{fn(){}},{rows:Array.from({length:2048},()=>({text:'é'.repeat(1000)}))}])assert.throws(()=>encodeNetworkPacket(input));
 const cycle={};cycle.value=cycle;assert.throws(()=>encodeNetworkPacket(cycle));
 assert.throws(()=>decodeNetworkPacket(new ArrayBuffer(2097153)));
});
test('off, string flags and pressure create no thread or file',async t=>{
 for(const options of [{enabled:false},{enabled:'true'},{geographyEnabled:false},{mode:'live-only'},{available:()=>false}]){
  const f=fixture(t,options),value=await f.service.start();assert.match(value.error,/disabled|storage-pressure/);
  assert.equal(f.service.stats().starts,0);assert(!fs.existsSync(f.file));
 }
});
test('real worker snapshots persist, read and seed current hour without main SQLite or PII',async t=>{
 const f=fixture(t);assert.equal((await f.service.start()).result.ready,true);
 const result=await f.service.writeHour(BASE/H,[{pattern,count:4}]);assert.equal(result.result.queries,4);
 const read=await f.service.read({instance:'fixture',fromMs:BASE,toMs:BASE+H,country:'FR',asn:64500});
 assert.equal(read.result.matchedQueries,4);assert.doesNotMatch(JSON.stringify(read.result),/1.1.1.1|fixture.example/);
 assert.equal((await f.service.loadHour(BASE/H)).result.matchedQueries,4);
 assert((await f.service.read({instance:'fixture',fromMs:BASE,toMs:BASE+H,client:'x'})).error.includes('filter-unavailable'));
 assert.deepEqual(await f.service.close({clean:true}),{closed:true});
});
test('queue admits one waiting packet, rejects overflow and times out without replaying queued jobs',async t=>{
 const f=fixture(t,{workerUrl:fake('stall'),deadlineMs:500});await f.service.start();
 const active=f.service.writeHour(BASE/H,[]),queued=f.service.read({instance:'fixture'});
 const rejected=await f.service.prune();assert.equal(rejected.error,'network-history-worker-busy');
 assert.equal(f.service.stats().queued,1);assert(f.service.stats().queuedBytes>0);
 const a=await active,b=await queued;assert.equal(a.error,'network-history-worker-timeout');assert.equal(a.outcome,'unknown');
 assert.equal(b.outcome,'not-started');await idle(f.service);assert.equal(f.service.stats().starts,1);
});
test('queued cancellation is not started; dispatched cancellation has unknown write outcome',async t=>{
 const f=fixture(t,{workerUrl:fake('delay'),deadlineMs:1000});await f.service.start();
 const active=f.service.writeHour(BASE/H,[]),queuedController=new AbortController();
 const queued=f.service.read({instance:'fixture'},{signal:queuedController.signal});queuedController.abort();
 assert.deepEqual(await queued,{error:'network-history-cancelled',outcome:'not-started'});assert((await active).result);
 const controller=new AbortController(),sent=f.service.writeHour(BASE/H,[],{signal:controller.signal});controller.abort();
 const result=await sent;assert.equal(result.error,'network-history-cancelled');assert.equal(result.outcome,'unknown');
 await idle(f.service);
});
test('protocol mismatch and oversized replies cannot settle another request or spawn a retry',async t=>{
 for(const mode of ['wrong-id','oversize','bad-token']){
  const f=fixture(t,{workerUrl:fake(mode)});await f.service.start();
  const result=await f.service.writeHour(BASE/H,[]);assert.equal(result.error,'network-history-worker-protocol');
  assert.equal(result.outcome,'unknown');await idle(f.service);assert.equal(f.service.stats().starts,1);
 }
});
test('worker exit settles active and queued jobs; only an explicit later call starts a replacement',async t=>{
 const f=fixture(t,{workerUrl:fake('crash')});await f.service.start();
 const active=f.service.writeHour(BASE/H,[]),queued=f.service.read({});
 assert.equal((await active).outcome,'unknown');assert.equal((await queued).outcome,'not-started');
 await idle(f.service);assert.equal(f.service.stats().starts,1);
 assert((await f.service.start()).result);assert.equal(f.service.stats().starts,2);
});
test('close drains active work, drops queued jobs, joins worker and is idempotent',async t=>{
 const f=fixture(t,{workerUrl:fake('delay')});await f.service.start();
 const active=f.service.writeHour(BASE/H,[]),queued=f.service.read({}),closing=f.service.close({clean:true});
 assert.equal((await queued).error,'network-history-closed');assert((await active).result);
 assert.deepEqual(await closing,{closed:true});assert.deepEqual(await f.service.close(),{closed:true});
 assert.equal((await f.service.start()).error,'network-history-disabled');
});
test('close deadline also covers a worker that acknowledges close but never exits',async t=>{
 const f=fixture(t,{workerUrl:fake('stall-close'),deadlineMs:500});await f.service.start();
 const value=await f.service.close();assert.equal(value.closed,true);assert.equal(value.error,'network-history-close-timeout');
});
test('blocked worker does not block the main event loop and rechecks pressure on queued dispatch',async t=>{
 let ticks=0,available=true;const f=fixture(t,{workerUrl:fake('delay'),available:()=>available});
 await f.service.start();const timer=setInterval(()=>ticks++,5);
 try{
  const first=f.service.writeHour(BASE/H,[]),queued=f.service.read({});available=false;
  assert((await first).result);assert.equal((await queued).error,'network-history-storage-pressure');assert(ticks>=5);
 }finally{clearInterval(timer);}
});

test('dropping an accepted queued write prevents a falsely clean database shutdown',async t=>{
 const f=fixture(t);await f.service.start();
 const active=f.service.writeHour(BASE/H,[{pattern,count:2}]);
 const queued=f.service.writeHour(BASE/H,[{pattern,count:3}]);
 const closing=f.service.close({clean:true});
 assert.equal((await queued).outcome,'not-started');assert.equal((await active).result.queries,2);await closing;
 assert.equal(f.service.stats().workerAlive,false);assert.equal(f.service.stats().uncertainWrites,true);
 const next=createNetworkHistoryService({file:f.file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>BASE+H});
 try{const value=await next.read({instance:'fixture',fromMs:BASE,toMs:BASE+H});assert.equal(value.result.matchedQueries,2);assert.equal(value.result.coverage,'gapped');}
 finally{await next.close();}
});

test('lost acknowledgement after real SQLite commit returns unknown and recovery does not double count',async t=>{
 const f=fixture(t,{workerUrl:fake('commit-exit')});await f.service.start();
 const value=await f.service.writeHour(BASE/H,[{pattern,count:7}]);assert.equal(value.outcome,'unknown');await idle(f.service);
 const next=createNetworkHistoryService({file:f.file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>BASE+H});
 try{
  const first=await next.read({instance:'fixture',fromMs:BASE,toMs:BASE+H});assert.equal(first.result.matchedQueries,7);assert.equal(first.result.coverage,'gapped');
  assert.equal((await next.writeHour(BASE/H,[{pattern,count:7}])).result.queries,7);
  assert.equal((await next.read({instance:'fixture',fromMs:BASE,toMs:BASE+H})).result.matchedQueries,7);
 }finally{await next.close();}
});


test('real worker ranking preserves weighted groups, same-IP conjunction and released reader',async t=>{
 const f=fixture(t);const multi=canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'Fixture'},
 {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',asn:64501,asnSource:'Fixture'}]});
 await f.service.writeHour(BASE/H,[{pattern:multi,count:7}]);
 const filters={instance:'fixture',fromMs:BASE,toMs:BASE+H},groups=[{id:'fixture',name:'Fixture',asns:[64500,64501]}];
 const ranked=await f.service.rank(filters,groups);assert.equal(ranked.result.providers[0].hits,7);assert.equal(ranked.result.asns.length,2);
 assert.equal((await f.service.rank({...filters,country:'FR',asn:64501},groups)).result.eligibleQueries,0);
 const selected=await f.service.rank({...filters,country:'FR',asn:64500},groups);assert.equal(selected.result.asns.length,1);assert.deepEqual(selected.result.asns[0].countries,['FR']);
 assert.doesNotMatch(JSON.stringify(ranked),/1.1.1.1|8.8.8.8|fixture.example/);
 assert.equal((await f.service.writeHour(BASE/H,[{pattern:multi,count:8}])).result.queries,8);
 assert.equal((await f.service.rank(filters,groups)).result.providers[0].hits,8);
});


test('real worker heatmap uses matching destinations only and releases SQLite before subsequent writes',async t=>{
 const f=fixture(t);const multi=canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',lat:47,lng:8,asn:64500,asnSource:'Fixture'},
 {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',lat:35,lng:139,asn:64501,asnSource:'Fixture'}]});
 await f.service.writeHour(BASE/H,[{pattern:multi,count:7}]);const filters={instance:'fixture',fromMs:BASE,toMs:BASE+H};
 const value=await f.service.heatmap(filters);assert.equal(value.result.hits,14);assert.equal(value.result.locatedQueries,7);assert.equal(value.result.data.features.length,2);
 assert.equal((await f.service.heatmap({...filters,country:'FR',asn:64501})).result.hits,0);
 const selected=await f.service.heatmap({...filters,country:'FR',asn:64500});assert.equal(selected.result.hits,7);assert.deepEqual(selected.result.data.features[0].geometry.coordinates,[8.5,47.5]);
 assert.equal((await f.service.writeHour(BASE/H,[{pattern:multi,count:8}])).result.queries,8);
 assert.equal((await f.service.heatmap(filters)).result.hits,16);
 assert.doesNotMatch(JSON.stringify(value),/1.1.1.1|8.8.8.8|fixture.example/);
});


test('country worker returns authoritative ISO coverage, adjacent 24h trend and explicit 7d retention limit',async t=>{
 const f=fixture(t),prior=BASE/H-25;await f.service.writeHour(prior,[{pattern,count:2}]);await f.service.writeHour(BASE/H,[{pattern,count:7}]);
 const value=await f.service.countries({instance:'fixture',fromMs:BASE+H-24*H,toMs:BASE+H});
 assert.equal(value.result.current.countryHits,7);assert.equal(value.result.current.distinctCountries,1);assert.equal(value.result.current.unknownRate,0);
 assert.equal(value.result.previous.countryHits,2);assert.equal(value.result.rows[0].code,'FR');assert.equal(value.result.rows[0].deltaHits,5);
 const week=await f.service.countries({instance:'fixture',fromMs:BASE+H-168*H,toMs:BASE+H});assert.equal(week.result.previous,null);assert.equal(week.result.previousUnavailableReason,'outside-network-retention');
 assert.equal((await f.service.writeHour(BASE/H,[{pattern,count:8}])).result.queries,8);
 assert.doesNotMatch(JSON.stringify(value),/1.1.1.1|fixture.example/);
});


test('country coverage metadata is opt-in and unknown filter weights retain their period',async t=>{
 const f=fixture(t),prior=BASE/H-25,unknown=canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'unknown.example',recordType:'A',status:'NXDOMAIN',filtered:false,destinations:[]});
 await f.service.writeHour(prior,[{pattern,count:2},{pattern:unknown,count:1}]);await f.service.writeHour(BASE/H,[{pattern,count:7},{pattern:unknown,count:3}]);
 const filters={instance:'fixture',fromMs:BASE+H-24*H,toMs:BASE+H,country:'FR'};
 const countries=await f.service.countries(filters);assert.equal(countries.result.current.countryHits,7);assert.equal(countries.result.current.unknownFilterQueries,3);assert.equal(countries.result.previous.unknownFilterQueries,1);
 const plain=await f.service.read(filters);assert(!('unknownFilterBuckets'in plain.result));assert(!('uncertainHours'in plain.result));
 assert.equal((await f.service.rank(filters)).result.eligibleQueries,7);assert.equal((await f.service.heatmap(filters)).result.state,'ready');
});
