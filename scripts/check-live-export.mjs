import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeLiveGeography } from '../public/live-geography-export.js';
import { LiveGeographyQueries } from '../public/live-geography-queries.js';
import { compileGeographyEvaluation, normalizeGeographyFilters } from '../public/geography-filters.js';

function fixture(){
 const live=new LiveGeographyQueries({now:()=>2000});
 for(let index=0;index<3;index++)live.accept({
   queryId:'fixture:1',timestamp:new Date(1000).toISOString(),queryBatch:{index,size:3,instance:'fixture'},
   data:{domain:'fixture.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',
     ip:['1.1.1.1','8.8.8.8','9.9.9.9'][index],password:'must-never-export',upstream:'https://secret.example'},
   destination:{countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index,token:'must-never-export'}
 });
 const filters={fromMs:0,toMs:2000,country:'FR',excludeLocal:true};
 return {snapshot:live.snapshot(filters),filters,capturedAt:2000};
}
test('JSON export uses the retained selected query and its matching destinations',()=>{
 const view=fixture();
 const json=serializeLiveGeography(view),data=JSON.parse(json);
 assert.equal(data.queryCount,1);
 assert.equal(data.records[0].destinations.length,2);
 assert(data.records[0].destinations.every(d=>d.countryCode==='FR'));
 assert.equal(data.coverage,'partial');
 assert.equal(data.filters.excludeLocal,true);
 assert.doesNotMatch(json,/must-never-export|secret.example|password|token/);
 assert.equal(view.snapshot.queries.length,1);
});
test('byte and query-count budgets refuse the whole export',()=>{
 assert.throws(()=>serializeLiveGeography(fixture(),1),/budget/);
 const view=fixture();view.snapshot.queries=Array(1001).fill(view.snapshot.queries[0]);
 assert.throws(()=>serializeLiveGeography(view),/snapshot/);
});
test('local-domain preference has the same predicate in detail and browser',()=>{
 const match=compileGeographyEvaluation({excludeLocal:true});
 assert.equal(match({domain:'host.local'}).state,'no-match');
 assert.equal(match({domain:'host.example'}).state,'match');
 assert.equal(match({}).state,'unknown');
 assert.throws(()=>normalizeGeographyFilters({excludeLocal:'true'}));
});

test('export preserves applied explicit provider grouping with provenance',()=>{
 const view=fixture();
 const data=JSON.parse(serializeLiveGeography({...view,providerGroups:[{id:'example',name:'Example',asns:[64500]}]}));
 assert.equal(data.providerGroups[0].asns[0],64500);
 assert.equal(data.providerGroupSource,'browser-user-asn-assignments');
});

test('export preserves validated watchlist and acquisition provenance without notification state',()=>{
 const view=fixture();view.snapshot.queries[0].query.acquisitionMode='live';
 const data=JSON.parse(serializeLiveGeography({...view,watchedCountries:['jp','FR','fr']}));
 assert.deepEqual(data.watchedCountries,['FR','JP']);assert.equal(data.records[0].acquisitionMode,'live');
 assert.equal(data.notices,undefined);
 assert.throws(()=>serializeLiveGeography({...view,watchedCountries:['ZZ']}));
 view.snapshot.queries[0].query.acquisitionMode='invented';
 assert.equal(JSON.parse(serializeLiveGeography(view)).records[0].acquisitionMode,'unknown');
});
