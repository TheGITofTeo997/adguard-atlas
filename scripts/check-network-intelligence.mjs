import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNetworkIntelligence, normalizeProviderGroups } from '../public/network-intelligence.js';
const frame=(asn,country='FR',organization='Example Network')=>({data:{provenance:'observed',ip:'1.1.1.1'},destination:{asn,countryCode:country,organization,asnSource:'Fixture-ASN',geoSource:'Fixture-City'}});
const query=messages=>({query:{client:'192.0.2.1',domain:'fixture.example',filtered:false},messages});
test('network hits deduplicate per query and keep countries linked to the same ASN',()=>{
 const snapshot={queries:[query([frame(64500),frame(64500),frame(64501,'JP')]),query([frame(64500)])]};
 const result=buildNetworkIntelligence(snapshot,{groups:[{id:'example',name:'Example provider',asns:[64500,64501]}]});
 assert.equal(result.asns.find(row=>row.key==='64500').hits,2);
 assert.deepEqual(result.asns.find(row=>row.key==='64500').countries,['FR']);
 assert.deepEqual(result.asns.find(row=>row.key==='64501').countries,['JP']);
 assert.equal(result.organizations[0].hits,2);assert.equal(result.providers[0].hits,2);
 assert.equal(result.unmappedProviderQueries,0);
});
test('ASN sources are independent of geographic sources and missing evidence remains unknown',()=>{
 const known=frame(64500);known.destination.geoSource=null;
 const missing=frame(64501);missing.destination.asnSource=null;
 const inferred={...frame(64502),data:{provenance:'inferred'}};
 const blocked={...query([frame(64503)]),query:{filtered:true}};
 const result=buildNetworkIntelligence({queries:[query([known,missing,inferred]),blocked]});
 assert.equal(result.eligibleQueries,1);assert.equal(result.asns.length,1);
 assert.equal(result.asns[0].countries.length,0);
 assert.equal(result.unknownAsnQueries,1);assert.equal(result.unknownOrganizationQueries,1);
 assert.equal(result.unmappedProviderQueries,1);
});
test('organization labels normalize compatibility characters, whitespace and case without domain inference',()=>{
 const result=buildNetworkIntelligence({queries:[query([frame(64500,'FR','  EXAMPLE   Network '),frame(64501,'JP','example network')])]});
 assert.equal(result.organizations.length,1);assert.equal(result.organizations[0].hits,1);
 assert.equal(result.providers.length,0);
});
test('ambiguous and malformed provider assignments are refused',()=>{
 for(const config of [null,[{id:'x',name:'X',asns:[0]}],[{id:'x',name:'X',asns:[64500,64500]}],
 [{id:'x',name:'X',asns:[64500]},{id:'y',name:'Y',asns:[64500]}],[{id:'x',name:'X',asns:[64500],domains:['example']}]]){
  assert.throws(()=>normalizeProviderGroups(config),TypeError);
 }
});
test('association lists declare truncation and too many rows refuse the complete ranking',()=>{
 const queries=Array.from({length:40},(_,i)=>({...query([frame(64500)]),query:{domain:'name-'+i+'.example',client:'client-'+i}}));
 const result=buildNetworkIntelligence({queries});
 assert.equal(result.asns[0].hits,40);assert.equal(result.asns[0].domains.length,32);
 assert(result.asns[0].truncated.includes('domains'));
 assert.equal(buildNetworkIntelligence({queries:Array.from({length:129},(_,i)=>query([frame(64000+i)]))}).state,'budget-exceeded');
});
