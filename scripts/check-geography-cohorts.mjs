import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalGeographyCohort, GeographyCohorts, COHORT_LIMITS } from './geography-cohorts-prototype.mjs';
const HOUR=3600000,base=Date.UTC(2026,11,13,12);
const dest=(ip,code,asn,extra={})=>({ip,provenance:'observed',countryCode:code,geoSource:'Fixture',asn,asnSource:'ASN fixture',organization:'Network '+asn,...extra});
const query=()=>({instance:'fixture',client:'192.0.2.1',domain:'EXAMPLE.org.',recordType:'a',status:'noerror',filtered:false,
 destinations:[dest('1.1.1.1','FR',64500),dest('8.8.8.8','FR',64501),dest('9.9.9.9','JP',64502)]});
function fixture(limits=COHORT_LIMITS){
 let now=base;
 const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now,limits});
 const record=(id,input=query(),timestampMs=now,mode='live')=>{cohorts.admit([{id,mode}]);cohorts.record([{id,timestampMs,query:input}]);};
 return {cohorts,record,close:()=>now=base+HOUR,advance:hours=>now=base+hours*HOUR,read:filter=>cohorts.select({fromMs:base,toMs:base+HOUR,...filter})};
}
test('canonical cohort preserves full sourced destination tuples but omits IDs, times and upstream secrets',()=>{
 const first=query(),second=query();second.destinations.reverse();second.domain='example.org';
 const a=canonicalGeographyCohort({...first,id:12,timestampMs:base,password:'secret',upstream:'private'});
 assert.deepEqual(a,canonicalGeographyCohort(second));
 assert.equal(a.domain,'example.org');assert.equal(a.destinations.length,3);
 assert.doesNotMatch(JSON.stringify(a),/secret|password|upstream|timestampMs/);
 assert.throws(()=>canonicalGeographyCohort({...first,destinations:Array(65).fill(first.destinations[0])}));
 assert.throws(()=>canonicalGeographyCohort({...first,destinations:[first.destinations[0],first.destinations[0]]}));
});
test('repeated complete query patterns coalesce without losing same-IP conjunction or per-query weights',()=>{
 const f=fixture();f.record(1);f.record(2);f.cohorts.record([{id:2,timestampMs:base,query:query()}]);f.close();
 assert.equal(f.cohorts.patterns,1);
 let selected=f.read({country:'FR',asn:64502});assert.equal(selected.matchedQueries,0);
 selected=f.read({country:'FR',asn:64500});assert.equal(selected.matchedQueries,2);assert.equal(selected.rows[0].count,2);
 assert.deepEqual(selected.rows[0].query.destinations.map(d=>d.ip),['1.1.1.1']);
 selected=f.read({country:'FR'});assert.equal(selected.matchedQueries,2);assert.equal(selected.rows[0].query.destinations.length,2);
 const all=f.read();assert.equal(all.rows.length,1);assert.equal(all.rows[0].hours[0].bucketStartMs,base);
 assert.equal(all.rows[0].query.timestampMs,undefined);
 selected.rows[0].query.destinations[0].asn=1;assert.equal(f.read({asn:64500}).matchedQueries,2);
});
test('ASN provenance is independent, unknown geography stays unknown, private and inferred IPs do not satisfy filters',()=>{
 const f=fixture(),input=query();
 input.destinations=[dest('1.1.1.1','FR',64500,{geoSource:null}),
  dest('8.8.8.8','JP',64501,{asnSource:null}),dest('10.0.0.1','FR',64502),dest('9.9.9.9','FR',64503,{provenance:'inferred'})];
 f.record(1,input);f.close();
 assert.equal(f.read({asn:64500}).matchedQueries,1);
 assert.equal(f.read({country:'FR'}).matchedQueries,0);assert.equal(f.read({country:'FR'}).unknownFilterQueries,1);
 const selected=f.read();assert.equal(selected.rows[0].query.privateAnswers,1);assert.equal(selected.rows[0].query.inferredAnswers,1);
 assert.equal(f.read({asn:64503}).matchedQueries,0);
});
test('event predicates apply before destination predicates and blocked queries never contribute countries',()=>{
 const f=fixture();f.record(1);f.record(2,{...query(),filtered:true});f.record(3,{...query(),domain:'host.local',client:'other'});f.close();
 assert.equal(f.read().matchedQueries,3);assert.equal(f.read({country:'FR'}).matchedQueries,2);
 assert.equal(f.read({country:'FR',excludeLocal:true,client:'192.0.2.1',domain:'EXAMPLE.org.',recordType:'A',status:'NOERROR'}).matchedQueries,1);
 assert.equal(f.read({segment:'guessed'}).error,'cohort-segment-unavailable');
 assert.equal(f.read({instance:'other'}).error,'cohort-instance-unavailable');
});
test('storage exhaustion invalidates the entire bucket before any selective filter can hide lost patterns',()=>{
 const f=fixture({...COHORT_LIMITS,patterns:1});f.record(1);f.record(2,{...query(),domain:'second.example'});f.close();
 assert.equal(f.cohorts.patterns,1);assert.equal(f.read({domain:'example.org'}).error,'cohort-incomplete');
 assert.equal(f.cohorts.skipped,1);
 for(const limit of [{bytes:1},{patternBytes:1}]){
  const g=fixture({...COHORT_LIMITS,...limit});g.record(1);g.close();assert.equal(g.read().error,'cohort-incomplete');assert.equal(g.cohorts.bytes,0);
 }
});
test('read cap is checked before filtering; partial hours and windows over seven days are refused',()=>{
 const f=fixture({...COHORT_LIMITS,readPatterns:1});f.record(1);f.record(2,{...query(),domain:'second.example'});f.close();
 assert.equal(f.read({domain:'no-match.example'}).error,'cohort-read-budget');
 assert.equal(f.read({fromMs:base+1}).error,'cohort-window-unsupported');
 assert.equal(f.read({toMs:base+2*HOUR}).error,'cohort-window-unsupported');
 const g=fixture({...COHORT_LIMITS,readBytes:1});g.record(1);g.close();assert.equal(g.read().error,'cohort-read-budget');
});
test('backfill and unknown admissions do not enter, pruning discards IDs and retention releases old patterns',()=>{
 const f=fixture({...COHORT_LIMITS,pending:1});f.record(1,query(),base,'backfill');f.record(2,query(),base,'unknown');assert.equal(f.cohorts.patterns,0);
 f.cohorts.admit([{id:3,mode:'live'},{id:4,mode:'live'}]);assert.equal(f.cohorts.pending.size,1);assert.equal(f.cohorts.admissionLoss,true);
 f.cohorts.discardPending();f.cohorts.record([{id:3,timestampMs:base,query:query()}]);assert.equal(f.cohorts.patterns,0);
 f.record(5);f.close();assert.equal(f.cohorts.patterns,1);f.advance(169);f.cohorts.expire();
 assert.equal(f.cohorts.patterns,0);assert.equal(f.cohorts.bytes,0);assert.equal(f.cohorts.buckets.size,0);
});

test('seven-day repeated patterns share one dictionary entry and expiry releases only unreferenced keys',()=>{
 let now=base;const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now});
 for(let hour=0;hour<168;hour++){
  now=base+hour*HOUR;cohorts.admit([{id:hour+1,mode:'live'}]);cohorts.record([{id:hour+1,timestampMs:now,query:query()}]);
 }
 now=base+168*HOUR;
 const result=cohorts.select({fromMs:base,toMs:now,country:'FR',asn:64500});
 assert.equal(cohorts.patterns,1);assert.equal(cohorts.references,168);assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].hours.length,168);assert.equal(result.matchedQueries,168);
 now=base+169*HOUR;cohorts.expire();assert.equal(cohorts.patterns,1);assert.equal(cohorts.references,167);
 now=base+337*HOUR;cohorts.expire();assert.equal(cohorts.patterns,0);assert.equal(cohorts.bytes,0);
});
test('reference budgets refuse whole buckets and reads even when a dictionary entry already exists',()=>{
 let now=base;const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now,limits:{...COHORT_LIMITS,references:1}});
 for(let i=0;i<2;i++){now=base+i*HOUR;cohorts.admit([{id:i+1,mode:'live'}]);cohorts.record([{id:i+1,timestampMs:now,query:query()}]);}
 now=base+2*HOUR;assert.equal(cohorts.patterns,1);assert.equal(cohorts.references,1);
 assert.equal(cohorts.select({fromMs:base,toMs:now}).error,'cohort-incomplete');
});

test('oversized response is refused and malformed IPs cannot be reclassified as private answers',()=>{
 const f=fixture({...COHORT_LIMITS,outputBytes:1});f.record(1);f.close();assert.equal(f.read().error,'cohort-output-budget');
 const input=query();input.destinations[0].ip='not-an-address';assert.throws(()=>canonicalGeographyCohort(input),/IP/);
});

test('network scope retains same-IP network evidence while omitting addresses, clients and domains',()=>{
 let now=base;const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now,scope:'network'});
 for(let id=1;id<=3;id++){
  const input={...query(),domain:id===3?'host.local':'private-'+id+'.example',client:'192.0.2.'+id};
  cohorts.admit([{id,mode:'live'}]);cohorts.record([{id,timestampMs:base,query:input}]);
 }
 now=base+HOUR;
 const read=filter=>cohorts.select({fromMs:base,toMs:now,...filter});
 assert.equal(cohorts.patterns,2);assert.equal(read({country:'FR',asn:64502}).matchedQueries,0);
 const selected=read({country:'FR',asn:64500,excludeLocal:true});assert.equal(selected.matchedQueries,2);
 assert.equal(selected.projectionScope,'network');assert.equal(selected.rows[0].query.domain,null);
 assert.equal(selected.rows[0].query.client,null);assert.equal(selected.rows[0].query.destinations[0].ip,undefined);
 assert.doesNotMatch(JSON.stringify(selected),/private-1|192.0.2.1|1.1.1.1/);
 assert.equal(read({client:'192.0.2.1'}).error,'cohort-filter-unavailable');
 assert.equal(read({domain:'private-1.example'}).error,'cohort-filter-unavailable');
});

test('exact byte and read-reference boundaries pass at N and refuse N+1',()=>{
 const bytes=Buffer.byteLength(JSON.stringify(canonicalGeographyCohort(query())));
 const f=fixture({...COHORT_LIMITS,bytes,patternBytes:bytes,readBytes:bytes});f.record(1);f.record(2);f.close();
 assert.equal(f.read().matchedQueries,2);assert.equal(f.cohorts.bytes,bytes);
 const small=fixture({...COHORT_LIMITS,bytes:bytes-1});small.record(1);small.close();assert.equal(small.read().error,'cohort-incomplete');
 let now=base;const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now,limits:{...COHORT_LIMITS,readReferences:1}});
 for(let i=0;i<2;i++){now=base+i*HOUR;cohorts.admit([{id:i+1,mode:'live'}]);cohorts.record([{id:i+1,timestampMs:now,query:query()}]);}
 now=base+2*HOUR;assert.equal(cohorts.select({fromMs:base,toMs:now}).error,'cohort-read-budget');
 assert.equal(cohorts.select({fromMs:base,toMs:base+HOUR}).matchedQueries,1);
});
