import test from 'node:test';import assert from 'node:assert/strict';
import {buildSegmentDashboard as build} from '../public/segment-dashboard.js';
const assignment=(segmentId='lan',revision=1,name=segmentId)=>({version:1,revision,scope:'prepared-observed-source',segmentId,status:segmentId===null?'unassigned':'assigned',reason:segmentId===null?'invalid-address':'configured-cidr',name:segmentId===null?'Unassigned':name,color:'#64748b'});
const message=(code='FR',extra={})=>({data:{provenance:'observed'},destination:{countryCode:code,geoSource:'Fixture',asnSource:'Fixture-ASN',asn:64500,organization:'Fixture Org',...extra}});
const record=(id,options={})=>({id,query:{instance:'fixture',segmentAssignment:assignment(),domain:'fixture.example',filtered:false,filteringKnown:true,...options.query},messages:options.messages??[message(),message()]});
const snapshot=queries=>({queries,unknown:2,pending:1,incomplete:3,omitted:4,evicted:5});
test('multi-IP counts one query, blocked rate uses known filtering denominator, revisions remain separate',()=>{
 const result=build(snapshot([record('a'),record('b',{query:{filtered:true}}),record('c',{query:{filtered:undefined}}),record('d',{query:{segmentAssignment:assignment('lan',2,'Renamed')}})]));
 assert.equal(result.state,'ready');assert.equal(result.queryCount,4);assert.equal(result.segmentRows.length,2);
 const row=result.segmentRows[0];assert.equal(row.queries,3);assert.equal(row.blockedRate,.5);assert.equal(row.knownFilteringQueries,2);assert.equal(row.unknownFilteringQueries,1);assert.equal(row.countryHits,1);assert.equal(row.providerHits,1);assert.equal(row.newCountries,null);assert.equal(result.previousPeriod,null);assert.equal(result.diagnostics.unknown,2);
});
test('GeoIP and ASN evidence are independent, per-query countries and providers deduplicate',()=>{
 const result=build(snapshot([record('a',{messages:[message(),message(),message('JP',{geoSource:null,organization:'Second Org'}),message('DE',{asnSource:null})]})]));
 const row=result.segmentRows[0];assert.equal(row.countryHits,2);assert.equal(row.providerHits,2);assert.equal(row.locatedQueries,1);assert.equal(row.partialLocationQueries,1);assert.equal(row.unknownProviderQueries,1);
 assert.deepEqual(row.countries.map(c=>c.key),['DE','FR']);
});
test('configured ASN groups supersede fallback organization and deduplicate per group/query',()=>{
 const result=build(snapshot([record('a',{messages:[message(),message('JP',{asn:64501,organization:'Different Org'})]})]),{groups:[{id:'isp',name:'Configured ISP',asns:[64500,64501]}]});
 const row=result.segmentRows[0];assert.equal(row.providerHits,1);assert.equal(row.providers[0].kind,'configured-group');assert.equal(row.providers[0].label,'Configured ISP');assert.equal(row.countryHits,2);
});
test('missing assignments differ from Unassigned, private/inferred/absent geography does not invent observations',()=>{
 const inferred=message();inferred.data.provenance='inferred';const result=build(snapshot([record('a',{query:{segmentAssignment:undefined}}),record('b',{query:{segmentAssignment:assignment(null)},messages:[inferred,{data:{},destination:null}]})]));
 assert.equal(result.unknownSegmentQueries,1);assert.equal(result.segmentRows.length,1);assert.equal(result.segmentRows[0].assignment.status,'unassigned');assert.equal(result.segmentRows[0].countryHits,0);assert.equal(result.segmentRows[0].unlocatedQueries,1);assert.equal(result.segmentRows[0].providerHits,0);assert.equal(result.domains[0].unassignedQueries,1);assert.equal(result.domains[0].unclassifiedQueries,1);
});
test('requested domain sharing counts stable IDs across revisions, exact instances and source gaps',()=>{
 const result=build(snapshot([record('a'),record('b',{query:{segmentAssignment:assignment('lan',2)}}),record('c',{query:{segmentAssignment:assignment('guest')}}),record('d',{query:{segmentAssignment:assignment(null)}}),record('e',{query:{segmentAssignment:undefined}})]));
 assert.equal(result.domains[0].hits,5);assert.equal(result.domains[0].namedSegmentCount,2);assert.equal(result.domains[0].observedRelation,'multiple-named-segments');assert.equal(result.domains[0].unclassifiedQueries,1);
 const other=build(snapshot([record('a',{query:{instance:'Ａ'}}),record('b',{query:{instance:'A'}})]));assert.equal(other.segmentRows.length,2);assert.equal(other.domains[0].namedSegmentCount,2);
});
test('top countries/providers/domains use complete denominators and deterministic ties',()=>{
 const queries=Array.from({length:30},(_,i)=>record('q'+i,{query:{domain:String(i).padStart(2,'0')+'.example'},messages:[message(i%2?'JP':'FR',{organization:'Org '+String(i).padStart(2,'0')})]}));
 const result=build(snapshot(queries));assert.equal(result.domains.length,20);assert.equal(result.distinctRequestedDomains,30);assert.equal(result.segmentRows[0].distinctProviders,30);assert.equal(result.segmentRows[0].providers.length,5);assert.equal(result.segmentRows[0].providerHits,30);assert.equal(result.domains[0].key,'00.example');
});
test('only selected messages contribute geography/provider; source query still counts once',()=>{
 const result=build(snapshot([record('a',{query:{destinations:[{countryCode:'JP'}]},messages:[message('FR')]})]));assert.deepEqual(result.segmentRows[0].countries.map(c=>c.key),['FR']);assert.equal(result.segmentRows[0].queries,1);
});
test('row, association, query/answer and cooperative time limits refuse complete result without a prefix',()=>{
 const queries=[record('a'),record('b',{query:{segmentAssignment:assignment('guest')}})];
 assert.deepEqual(build(snapshot(queries),{maxRows:1}),{state:'unavailable',reason:'segment-row-budget'});
 assert.deepEqual(build(snapshot(queries),{maxAssociations:1}),{state:'unavailable',reason:'association-budget'});
 let ticks=0;assert.equal(build(snapshot(queries),{clock:()=>ticks++*100}).reason,'time-budget');
 assert.equal(build(snapshot(Array.from({length:1001},(_,i)=>record('q'+i)))).reason,'query-budget');
 assert.equal(build(snapshot([record('a',{messages:Array.from({length:65},()=>message())})])).reason,'answer-budget');
});
test('duplicate query IDs and conflicting descriptors for same prepared key are refused',()=>{
 assert.equal(build(snapshot([record('a'),record('a')])).reason,'invalid-query');
 assert.equal(build(snapshot([record('a'),record('b',{query:{segmentAssignment:assignment('lan',1,'Wrong rename')}})])).reason,'inconsistent-assignment');
});
test('invalid assignments/groups/instance rejected, absent domains tracked, empty snapshot has no invented zeros',()=>{
 assert.equal(build(snapshot([record('a',{query:{segmentAssignment:{bad:true}}})])).reason,'invalid-assignment');
 assert.equal(build(snapshot([record('a',{query:{instance:''}})])).reason,'invalid-instance');
 assert.equal(build(snapshot([]),{groups:[{invalid:true}]}).reason,'invalid-provider-groups');
 const empty=build(snapshot([]));assert.deepEqual(empty.segmentRows,[]);assert.equal(empty.previousPeriod,null);assert.equal(empty.newCountries,null);
 const badDomain=build(snapshot([record('a',{query:{domain:'bad domain'}})]));assert.equal(badDomain.unknownDomainQueries,1);assert.equal(badDomain.distinctRequestedDomains,0);
});

test('oversize result is refused after bounded reduction, never exported as a prefix',()=>{
 const codes=['FR','DE','GB','US','JP','CN','AU','CA','IT','BR','IN','SG'];
 const queries=Array.from({length:128},(_,i)=>record('q'+i,{query:{instance:'i'.repeat(128),segmentAssignment:assignment('lan',i,'名'.repeat(64))},messages:codes.map((code,j)=>message(code,{organization:'Org '+j+'x'.repeat(120)}))}));
 assert.deepEqual(build(snapshot(queries),{clock:()=>0}),{state:'unavailable',reason:'result-byte-budget'});
});

test('authoritative unknown filtering is not silently treated as a known allow',()=>{
 const result=build(snapshot([record('a',{query:{filtered:false,filteringKnown:false}}),record('b',{query:{filtered:false,filteringKnown:undefined}})]));const row=result.segmentRows[0];assert.equal(row.blockedRate,null);assert.equal(row.knownFilteringQueries,0);assert.equal(row.unknownFilteringQueries,2);assert.equal(row.eligibleQueries,0);
});

test('different Unassigned reasons aggregate without false descriptor conflicts',()=>{
 const a=assignment(null),b={...assignment(null),reason:'no-matching-cidr'},result=build(snapshot([record('a',{query:{segmentAssignment:a}}),record('b',{query:{segmentAssignment:b}})]));assert.equal(result.state,'ready');assert.equal(result.segmentRows.length,1);assert.equal(result.segmentRows[0].queries,2);assert.deepEqual(result.segmentRows[0].assignmentReasons,{'invalid-address':1,'no-matching-cidr':1});
});
