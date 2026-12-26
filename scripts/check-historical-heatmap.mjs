import test from 'node:test';
import assert from 'node:assert/strict';
import { validateHistoricalHeatmap } from '../public/historical-heatmap-ui.js';
import { heatmapNetworkHistory } from '../server/network-history-heatmap.js';
const point=(lat,lng,extra={})=>({lat,lng,provenance:'observed',geoSource:'Fixture',geoVersion:'v1',...extra});
const row=(count,destinations,extra={})=>({count,query:{filtered:false,destinations,...extra}});
const history=rows=>({coverage:'gapped',aggregation:'hourly-network-pattern',projectionScope:'network',upstreamComplete:false,currentHourExcluded:true,
 matchedQueries:rows.reduce((n,r)=>n+r.count,0),rows});
test('historical heatmap weights distinct query cells, not distinct IPs/ASNs, and preserves gap coverage',()=>{
 const result=heatmapNetworkHistory(history([row(1000000000,[point(47,8),point(47.1,8.2),point(35,139)]),row(3,[point(47,8)])]));
 assert.equal(result.hits,2000000003);assert.equal(result.maxHits,1000000003);assert.equal(result.locatedQueries,1000000003);
 assert.equal(result.eligibleQueries,1000000003);assert.equal(result.data.features.length,2);assert.equal(result.coverage,'gapped');
 assert.equal(result.resolutionDegrees,1);assert.deepEqual(result.geoSources,['Fixture']);assert.deepEqual(result.geoVersions,['v1']);
 assert.equal(result.unknownVersionQueries,0);assert(!('rows'in result));assert.deepEqual(result.unavailableAssociations,['ips','clients','domains']);
});
test('GeoIP evidence is independent of ASN; blocked, inferred and missing locations do not invent density',()=>{
 const result=heatmapNetworkHistory(history([row(7,[point(47,8,{asnSource:null}),point(35,139,{geoSource:null})],{privateAnswers:1,inferredAnswers:1}),
  row(2,[]),row(10,[point(0,0)],{filtered:true}),row(3,[point(1,1,{provenance:'inferred'})]),row(4,[point(2,2,{geoVersion:null})])]));
 assert.equal(result.eligibleQueries,16);assert.equal(result.locatedQueries,11);assert.equal(result.hits,11);assert.equal(result.unknownQueries,12);
 assert.equal(result.privateAnswerQueries,7);assert.equal(result.inferredAnswerQueries,7);assert.equal(result.unknownVersionQueries,4);
});
test('boundaries deduplicate the antimeridian and cell caps refuse the complete layer',()=>{
 const result=heatmapNetworkHistory(history([row(2,[point(90,180),point(90,-180),point(-90,0)])]));
 assert.equal(result.hits,4);assert.equal(result.data.features.length,2);
 const rows=Array.from({length:513},(_,i)=>row(1,[point(Math.floor(i/360)-80,i%360-180)]));
 assert.throws(()=>heatmapNetworkHistory(history(rows)),/heatmap-budget/);
 assert.equal(heatmapNetworkHistory(history(rows.slice(0,512)),{clock:()=>0}).data.features.length,512);
});
test('pattern, weight, sum, timeout and cancellation limits never return a partial layer',()=>{
 for(const count of [0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>heatmapNetworkHistory(history([row(count,[])])));
 assert.throws(()=>heatmapNetworkHistory(history([row(Number.MAX_SAFE_INTEGER,[point(1,1),point(3,3)])])),/heatmap-budget/);
 assert.throws(()=>heatmapNetworkHistory(history(Array.from({length:2049},()=>row(1,[])))),/pattern-budget/);
 assert.equal(heatmapNetworkHistory(history(Array.from({length:2048},()=>row(1,[]))),{clock:()=>0}).eligibleQueries,2048);
 assert.throws(()=>heatmapNetworkHistory(history([]),{cancelled:()=>true}),/cancelled/);
 let tick=0;assert.throws(()=>heatmapNetworkHistory(history([row(1,[])]),{clock:()=>tick+=51}),/time-budget/);
});
test('GeoIP evidence lists have declared truncation rather than unbounded source/version arrays',()=>{
 const result=heatmapNetworkHistory(history(Array.from({length:40},(_,i)=>row(1,[point(1,1,{geoSource:'source-'+i,geoVersion:'version-'+i})]))));
 assert.equal(result.hits,40);assert.equal(result.geoSources.length,32);assert.equal(result.geoVersions.length,32);assert.equal(result.evidenceTruncated,true);
});


test('UI rejects inconsistent units, counts, filters, unexpected PII and invalid cell coordinates',()=>{
 const fromMs=Date.UTC(2026,11,12),toMs=fromMs+86400000;
 const result={...heatmapNetworkHistory(history([row(7,[point(1,1)])])),fromMs,toMs,window:'24h',unknownFilterQueries:0,skippedQueries:0,captureUncertaintyHours:0,filters:{instance:'fixture',fromMs,toMs}};
 validateHistoricalHeatmap(result);
 for(const mutate of [v=>v.hits++,v=>v.maxHits++,v=>v.coverage='complete',v=>v.data.features[0].geometry.coordinates=[180,0],v=>v.data.features[0].properties.ip='unexpected',v=>v.data.features.push(v.data.features[0]),v=>v.filters.fromMs++,v=>v.filters.client='unexpected',v=>v.rows=[],v=>v.upstreamComplete=true,v=>v.unknownQueries=8]){
  const value=structuredClone(result);mutate(value);assert.throws(()=>validateHistoricalHeatmap(value));
 }
});
