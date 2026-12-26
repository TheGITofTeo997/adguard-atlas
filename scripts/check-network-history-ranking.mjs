import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNetworkHistory } from '../public/network-history-ui.js';
import { EventEmitter } from 'node:events';
import { rankNetworkHistory } from '../server/network-history-ranking.js';
import { registerNetworkHistoryRoutes } from '../server/network-history-routes.js';
const destination=(asn,countryCode='FR')=>({provenance:'observed',asn,organization:'Fixture',asnSource:'ASN fixture',asnVersion:'v1',countryCode,geoSource:'Geo fixture'});
const history=(rows)=>({coverage:'gapped',projectionScope:'network',upstreamComplete:false,matchedQueries:rows.reduce((s,r)=>s+r.count,0),rows});
const row=(count,destinations)=>({count,query:{filtered:false,destinations}});
const groups=[{id:'fixture',name:'Fixture provider',asns:[64500,64501]}];
test('weighted pattern counts once per ASN, organization and provider, without PII associations',()=>{
 const result=rankNetworkHistory(history([row(1000000000,[destination(64500),destination(64500),destination(64501,'JP')]),row(3,[destination(64500)])]),{groups});
 assert.equal(result.eligibleQueries,1000000003);assert.equal(result.asns[0].hits,1000000003);
 assert.equal(result.asns[1].hits,1000000000);assert.equal(result.providers[0].hits,1000000003);
 assert.equal(result.organizations[0].hits,1000000003);assert.deepEqual(result.asns[0].countries,['FR']);
 assert.deepEqual(result.providers[0].countries,['FR','JP']);assert.equal(result.coverage,'gapped');assert(!('rows'in result));
 for(const r of result.asns)for(const f of ['ips','clients','domains'])assert.deepEqual(r[f],[]);
 assert.deepEqual(result.unavailableAssociations,['ips','clients','domains']);
});
test('weighted missing evidence and blocked queries do not invent ASN coverage',()=>{
 const known=destination(64500);known.geoSource=null;
 const unknown=destination(64501);unknown.asnSource=null;
 const blocked=row(100,[destination(64502)]);blocked.query.filtered=true;
 const result=rankNetworkHistory(history([row(7,[known,unknown]),blocked]));
 assert.equal(result.eligibleQueries,7);assert.equal(result.unknownAsnQueries,7);assert.equal(result.unknownOrganizationQueries,7);
 assert.equal(result.unmappedProviderQueries,7);assert.equal(result.asns.length,1);assert.deepEqual(result.asns[0].countries,[]);
});
test('invalid weights, unsafe totals, caps, cancellation and time budgets refuse the whole ranking',()=>{
 for(const count of [0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>rankNetworkHistory(history([row(count,[])])));
 assert.throws(()=>rankNetworkHistory(history([row(Number.MAX_SAFE_INTEGER,[]),row(1,[])])),/ranking-budget/);
 assert.throws(()=>rankNetworkHistory(history(Array.from({length:129},(_,i)=>row(1,[destination(64000+i)])))),/ranking-budget/);
 assert.throws(()=>rankNetworkHistory(history([]),{cancelled:()=>true}),/cancelled/);
 let time=0;assert.throws(()=>rankNetworkHistory(history([row(1,[])]),{clock:()=>time+=51}),/time-budget/);
 assert.throws(()=>rankNetworkHistory(history([]),{groups:[...groups,{...groups[0],id:'duplicate'}]}));
});
function router(capture,canRead=()=>true){
 let time=Date.UTC(2026,11,13,12,34),handlers={};
 registerNetworkHistoryRoutes({get(p,h){handlers.GET=h;},post(p,...h){handlers.POST=h.at(-1);}},{capture,instance:'fixture',now:()=>time,canRead,json:()=>{}});
 return {advance:()=>time+=60000,async call(body={},headers={},verb='POST'){
  const res=new EventEmitter(),reply={status:200,headers:{}};
  res.set=(k,v)=>{reply.headers[k]=v;return res;};res.status=n=>{reply.status=n;return res;};res.json=body=>{reply.body=body;res.writableEnded=true;return res;};
  await handlers[verb]({body,headers:{host:'atlas.fixture',...headers}},res);assert.equal(res.listenerCount('close'),0);return reply;
 }};
}
test('route is off without worker, rejects unsupported fields and cross-origin before reading',async()=>{
 assert.equal((await router(null).call()).status,404);
 let reads=0;const route=router({service:{stats:()=>({}),rank:()=>{reads++;}}});
 for(const body of [null,[],{window:'toString'},{window:'365d'},{filters:{client:'x'}},{filters:{domain:'x'}},{filters:{segment:'x'}},{filters:{fromMs:1}},{filters:{asn:'64500'}},{groups:[{id:'x',name:'X',asns:[0]}]},{unknown:true}])assert.equal((await route.call(body)).status,400);
 assert.equal((await route.call({}, {origin:'https://other.fixture'})).status,403);assert.equal(reads,0);
 assert.equal((await route.call({}, {},'GET')).status,405);
});
test('route bounds window, passes explicit groups, rate limits globally and defers without worker reads',async()=>{
 let calls=[];const service={stats:()=>({inFlight:0,queued:0}),rank:async(...args)=>{calls.push(args);return {result:{state:'ready'}};}};
 const route=router({service});const first=await route.call({window:'7d',filters:{country:'fr',asn:64500},groups});
 assert.equal(first.status,200);assert.equal(first.body.filters.country,'FR');assert.equal(first.body.filters.toMs-first.body.filters.fromMs,168*3600000);
 assert.equal(first.body.filters.toMs%3600000,0);assert.deepEqual(calls[0][1],groups);assert(calls[0][2].signal instanceof AbortSignal);
 assert.equal((await route.call({window:'24h'})).status,429);assert.equal(calls.length,1);
 route.advance();assert.equal((await route.call()).status,200);
 assert.equal((await router({service},()=>false).call()).status,503);
 service.stats=()=>({inFlight:1});assert.equal((await router({service}).call()).status,503);assert.equal(calls.length,2);
});
test('route preserves bounded worker refusals instead of presenting empty rankings',async()=>{
 for(const [error,status]of [['network-history-ranking-budget',422],['network-history-incomplete',503],['network-history-sqlite-busy',503]]){
  const service={stats:()=>({}),rank:async()=>({error})};const reply=await router({service}).call();
  assert.equal(reply.status,status);assert.equal(reply.body.error,error);
 }
});


test('safe category totals and the 2048 weighted-pattern ceiling never return rounded counts',()=>{
 assert.throws(()=>rankNetworkHistory(history([row(Number.MAX_SAFE_INTEGER,[destination(64500),destination(64501)])])),/ranking-budget/);
 assert.equal(rankNetworkHistory(history(Array.from({length:2048},()=>row(1,[]))),{clock:()=>0}).eligibleQueries,2048);
 assert.throws(()=>rankNetworkHistory(history(Array.from({length:2049},()=>row(1,[])))),/pattern-budget/);
 const r=row(7,[]);r.query.privateAnswers=1;r.query.inferredAnswers=1;
 const result=rankNetworkHistory(history([r]));assert.equal(result.privateAnswerQueries,7);assert.equal(result.inferredAnswerQueries,7);
});


test('browser validation refuses invented coverage, unexpected PII and invalid hit counts',()=>{
 const result={...rankNetworkHistory(history([row(7,[destination(64500)])])),window:'24h',aggregation:'hourly-network-pattern',currentHourExcluded:true,
 fromMs:Date.UTC(2026,11,12),toMs:Date.UTC(2026,11,13),unknownFilterQueries:0,skippedQueries:0,captureUncertaintyHours:0};
 validateNetworkHistory(result);
 for(const mutate of [v=>v.upstreamComplete=true,v=>v.coverage='complete',v=>v.toMs++,v=>v.unknownAsnQueries=8,v=>v.asns[0].hits=8,v=>v.asns[0].clients.push('unexpected'),v=>v.asns.push(v.asns[0])]){
  const value=structuredClone(result);mutate(value);assert.throws(()=>validateNetworkHistory(value));
 }
});


test('ranking and heatmap share one admission budget and destination filters; heatmap rejects provider groups',async()=>{
 let ranks=0,heats=0;const service={stats:()=>({}),rank:async()=>{ranks++;return {result:{}};},heatmap:async(filters)=>{heats++;return {result:{filters,hits:7}};}};
 const route=router({service});assert.equal((await route.call({view:'heatmap',groups})).status,400);
 assert.equal((await route.call({view:'unknown'})).status,400);assert.equal(heats,0);
 assert.equal((await route.call({view:'heatmap',filters:{country:'FR',asn:64500}})).body.hits,7);
 assert.equal((await route.call()).status,429);assert.equal(heats,1);assert.equal(ranks,0);
 route.advance();assert.equal((await route.call()).status,200);assert.equal(ranks,1);
 assert.equal((await route.call({view:'heatmap'})).status,429);assert.equal(heats,1);
});


test('observed country view shares the existing network admission limit and rejects provider group configuration',async()=>{
 let reads=0;const route=router({service:{stats:()=>({}),countries:async()=>{reads++;return {result:{rows:[]}};}}});
 assert.equal((await route.call({view:'countries',groups})).status,400);
 assert.equal((await route.call({view:'countries'})).status,200);assert.equal(reads,1);
 assert.equal((await route.call({view:'heatmap'})).status,429);assert.equal((await route.call()).status,429);
});
