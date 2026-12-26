import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveGeographyQueries } from '../public/live-geography-queries.js';
import { DNSPoller } from '../server/dns-poller.js';

const frame=(index,code='FR',id='fixture:1')=>({
  type:'dns_query',queryId:id,queryBatch:{index,size:3,instance:'fixture'},timestamp:'2026-12-13T12:00:00Z',
  data:{domain:'fixture.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed'},
  destination:{countryCode:code,geoSource:'Fixture-City',asnSource:'Fixture-ASN',asn:64500+index,organization:'Fixture-'+index}
});
test('out-of-order multi-IP groups produce one query and keep same-destination conjunctions',()=>{
 const live=new LiveGeographyQueries();
 assert.equal(live.accept(frame(2,'JP')).state,'pending');
 assert.equal(live.accept(frame(2,'JP')).state,'duplicate');
 assert.equal(live.accept(frame(0)).state,'pending');
 assert.equal(live.snapshot().queries.length,0);
 assert.equal(live.accept(frame(1)).state,'complete');
 assert.equal(live.snapshot().queries.length,1);
 assert.equal(live.snapshot({country:'FR'}).queries[0].messages.length,2);
 assert.equal(live.snapshot({country:'FR',asn:64502}).queries.length,0);
 assert.equal(live.snapshot({country:'JP',asn:64502}).queries[0].messages.length,1);
 assert.equal(live.accept(frame(0)).state,'duplicate');
});
test('missing metadata and partial frames remain unavailable instead of guessed complete',()=>{
 let now=0;
 const live=new LiveGeographyQueries({now:()=>now,pendingMs:10});
 assert.equal(live.accept({...frame(0),queryBatch:undefined}).state,'unavailable');
 live.accept(frame(0));now=10;
 const result=live.snapshot();
 assert.equal(result.queries.length,0);assert.equal(result.pending,0);assert.equal(result.incomplete,1);
 assert.equal(result.omitted,1);assert.equal(result.bytes,0);
});
test('inconsistent identity and capacity refusal release bounded pending bytes',()=>{
 const live=new LiveGeographyQueries({maxPending:1,maxBytes:10000});
 live.accept(frame(0));
 assert.equal(live.accept(frame(0,'FR','other')).state,'budget-exceeded');
 assert.equal(live.accept({...frame(1),data:{...frame(1).data,domain:'other.example'}}).state,'inconsistent');
 assert.equal(live.snapshot().bytes,0);
 const tiny=new LiveGeographyQueries({maxBytes:1});
 assert.equal(tiny.accept(frame(0)).state,'budget-exceeded');
 assert.equal(tiny.snapshot().bytes,0);
});
test('retained query count and age evict explicitly without changing remaining query totals',()=>{
 let now=0;
 const live=new LiveGeographyQueries({maxQueries:1,maxAgeMs:10,now:()=>now});
 for(const id of ['one','two'])for(let i=0;i<3;i++)live.accept(frame(i,'FR',id));
 assert.equal(live.snapshot().queries.length,1);assert.equal(live.snapshot().evicted,1);
 now=10;assert.equal(live.snapshot().queries.length,0);assert.equal(live.snapshot().bytes,0);
});
test('unknown sources and over-budget query fanout are distinguishable',()=>{
 const live=new LiveGeographyQueries();
 for(let i=0;i<3;i++)live.accept({...frame(i),destination:{...frame(i).destination,asnSource:null}});
 assert.equal(live.snapshot({asn:64500}).unknown,1);
 assert.equal(live.snapshot({country:'IT',asn:64500}).unknown,0);
 assert.equal(live.accept({...frame(0,'FR','large'),queryBatch:{index:0,size:65,instance:'fixture'}}).state,'unavailable');
});
test('publisher metadata is opt-in and does not change message count, identity or DNS calls',()=>{
 const publish=active=>{
   const poller=new DNSPoller({}, {}, {liveFiltersEnabled:active},null,{instance:'fixture'},{});
   const sent=[];poller.broadcast=message=>sent.push(message);
   poller.publishPrepared({id:1,entry:{timestampRaw:'fixture-time'},messages:[frame(0),frame(1),frame(2,'JP')].map(({queryBatch,...message})=>message)});
   return sent;
 };
 const on=publish(true),off=publish(false);
 assert.equal(on.length,3);assert.equal(off.length,3);
 assert(off.every(message=>!Object.hasOwn(message,'queryBatch')));
 // The producer normally creates messages without group metadata.
 assert.deepEqual(on.map(m=>m.queryBatch),[0,1,2].map(index=>({index,size:3,instance:'fixture',acquisitionMode:'unknown'})));
 assert.deepEqual(on.map(m=>m.queryId),off.map(m=>m.queryId));
});

test('actual enrichment and live reconstruction preserve three lookups and one multi-country query',async()=>{
 async function run(active){
  let lookups=0,resolutions=0;
  const geo={getSource:()=>({}),async lookup(ip){lookups++;return {countryCode:ip==='9.9.9.9'?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500};}};
  const dns={async resolveCNAME(){resolutions++;throw Error('Unexpected DNS resolution');}};
  const poller=new DNSPoller(dns,geo,{liveFiltersEnabled:active,inferDnsAnswers:false},null,{instance:'fixture'},{});
  const entry={timestamp:new Date(),timestampRaw:new Date().toISOString(),domain:'fixture.example',client:'192.0.2.1',type:'A',status:'NOERROR',filtered:false,answer:['1.1.1.1','8.8.8.8','9.9.9.9']};
  const prepared=await poller.prepareDNSEntry(entry),sent=[];
  poller.broadcast=message=>sent.push(message);poller.publishPrepared({id:1,...prepared});
  return {lookups,resolutions,sent};
 }
 const off=await run(false),on=await run(true);
 assert.equal(off.lookups,3);assert.equal(on.lookups,3);assert.equal(on.resolutions,0);assert.equal(off.resolutions,0);
 const live=new LiveGeographyQueries();for(const message of on.sent)live.accept(message);
 assert.equal(live.snapshot().queries.length,1);
 assert.equal(live.snapshot({country:'FR'}).queries[0].messages.length,2);
});
