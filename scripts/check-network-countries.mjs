import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeNetworkCountries } from '../server/network-history-countries.js';
import { validateNetworkCountries } from '../public/network-countries-ui.js';
const H=3600000,TO=Date.UTC(2026,11,13,12),FROM=TO-24*H;
const destination=(code,extra={})=>({provenance:'observed',countryCode:code,geoSource:'Fixture',geoVersion:'v1',...extra});
const row=(count,destinations,at=FROM,extra={})=>({count,hours:[{bucketStartMs:at,count}],query:{filtered:false,destinations,...extra}});
function fixture(rows,extra={}){
 return {rows,observingSince:FROM-24*H,scannedPatterns:rows.length,scannedReferences:rows.reduce((n,r)=>n+r.hours.length,0),
  hourSnapshots:[{bucketStartMs:FROM-24*H},{bucketStartMs:FROM}],uncertainHours:[],unknownFilterBuckets:[],...extra};
}
const summarize=(data,options={})=>({...summarizeNetworkCountries(data,{fromMs:FROM,toMs:TO,...options}),window:'24h'});
test('one query-country hit across IPs, distinct counts, full denominator and adjacent comparison are explicit',()=>{
 const data=summarize(fixture([row(7,[destination('FR'),destination('FR'),destination('JP')]),row(3,[destination('FR')]),row(2,[destination('FR')],FROM-H),row(5,[destination('IT')],FROM-H)]));
 validateNetworkCountries(data,'24h');assert.equal(data.current.matchedQueries,10);assert.equal(data.current.countryHits,17);assert.equal(data.current.distinctCountries,2);
 assert.deepEqual(data.rows.map(r=>[r.code,r.currentHits,r.previousHits,r.deltaHits]),[['FR',10,2,8],['JP',7,0,7]]);
 assert.equal(data.rows[0].currentShare,10/17);assert.equal(data.previous.countryHits,7);assert.equal(data.rows[0].previousShare,2/7);
 assert.equal(data.current.unknownRate,0);assert.equal(data.pendingQueries,null);
});
test('unknown rate uses unblocked captured queries, not country-hit sums; partial evidence remains separate',()=>{
 const rows=[row(4,[destination('FR'),destination(null)]),row(3,[],FROM,{status:'NXDOMAIN',localDomain:true,privateAnswers:1}),
  row(2,[destination('JP')],FROM,{filtered:true}),row(1,[destination('IT',{geoSource:null})],FROM,{inferredAnswers:1}),row(2,[destination('DE',{geoVersion:null})])];
 const data=summarize(fixture(rows));validateNetworkCountries(data,'24h');
 assert.equal(data.current.matchedQueries,12);assert.equal(data.current.blockedQueries,2);assert.equal(data.current.eligibleQueries,10);
 assert.equal(data.current.locatedQueries,6);assert.equal(data.current.unlocatedQueries,4);assert.equal(data.current.unknownRate,.4);assert.equal(data.current.partialLocationQueries,4);
 assert.equal(data.current.localDomainQueries,3);assert.equal(data.current.privateAnswerQueries,3);assert.equal(data.current.inferredAnswerQueries,1);assert.equal(data.current.nxdomainQueries,3);assert.equal(data.current.unknownGeoVersionQueries,2);
});
test('deterministic ties and top 20 retain the distinct count and all-hit denominator',()=>{
 const codes=['AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ','BA','BB','BD','BE','BF'];
 const data=summarize(fixture(codes.toReversed().map(code=>row(1,[destination(code)]))));validateNetworkCountries(data,'24h');
 assert.equal(data.rows.length,20);assert.equal(data.current.distinctCountries,21);assert.equal(data.current.countryHits,21);assert.equal(data.rows[0].code,'AD');assert.equal(data.rows[0].currentShare,1/21);
});
test('missing previous capture and outside-retention comparisons are unavailable, never invented zeros',()=>{
 const f=fixture([row(1,[destination('FR')])],{hourSnapshots:[{bucketStartMs:FROM}]});
 for(const [options,reason]of [[{},'no-captured-hours'],[{previousSupported:false},'outside-network-retention']]){
  const data=summarize(f,options);validateNetworkCountries(data,'24h');assert.equal(data.previous,null);assert.equal(data.previousUnavailableReason,reason);assert.equal(data.rows[0].deltaHits,null);assert.equal(data.rows[0].previousHits,null);
 }
 const empty=summarize(fixture([]));assert.equal(empty.current.unknownRate,null);assert.equal(empty.current.distinctCountries,0);
});
test('query weights split by hour, gaps and unknown filter evidence remain in the proper period',()=>{
 const r=row(12,[destination('FR')]);r.hours=[{bucketStartMs:FROM-H,count:5},{bucketStartMs:FROM,count:7}];
 const data=summarize(fixture([r],{uncertainHours:[(FROM-H)/H],unknownFilterBuckets:[{bucketStartMs:FROM,count:3}]}));validateNetworkCountries(data,'24h');
 assert.equal(data.current.countryHits,7);assert.equal(data.previous.countryHits,5);assert.equal(data.current.coverage,'partial');assert.equal(data.previous.coverage,'gapped');assert.equal(data.current.unknownFilterQueries,3);
});
test('caps, overflow, timeout and cancellation refuse the complete response',()=>{
 assert.throws(()=>summarize(fixture(Array.from({length:2049},()=>row(1,[])))),/pattern-budget/);
 assert.throws(()=>summarize(fixture([row(Number.MAX_SAFE_INTEGER,[destination('FR'),destination('JP')])])),/count-budget/);
 assert.throws(()=>summarize(fixture([]),{cancelled:()=>true}),/cancelled/);
 let time=0;assert.throws(()=>summarize(fixture([row(1,[])]),{clock:()=>time+=51}),/time-budget/);
});
test('browser validation refuses fabricated coverage, shares, unknown rate and comparison',()=>{
 const base=summarize(fixture([row(7,[destination('FR')])]));
 for(const mutate of [v=>v.current.unknownRate=.5,v=>v.current.eligibleQueries++,v=>v.current.distinctCountries=0,v=>v.rows[0].code='XX',v=>v.rows[0].currentShare=.5,v=>v.current.coverage='complete',v=>v.previous.toMs++]){
  const value=structuredClone(base);mutate(value);assert.throws(()=>validateNetworkCountries(value,'24h'));
 }
});
