import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AnalyticsStore } from '../server/analytics-store.js';
import { DETAIL_LIMITS, DETAIL_SQL, readGeographyDetail } from '../server/geography-detail-reader.js';
import { createGeographyDetail } from '../server/geography-detail.js';
import { compileGeographyFilters } from '../public/geography-filters.js';

const filters={instance:'fixture',fromMs:1000,toMs:31000};
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-detail-'));
  const file=path.join(dir,'fixture.sqlite');
  const store=new AnalyticsStore(file),db=store.db;
  const ips=['1.1.1.1','8.8.8.8','9.9.9.9'];
  const destinations=['FR','FR','JP'].map((countryCode,i)=>({countryCode,geoSource:'Fixture-City',asnSource:'Fixture-ASN',asn:64500+i,organization:'Fixture-'+i}));
  let fingerprint=0;
  function put(n=1, mutate=()=>{}, instance='fixture') {
    for(let i=0;i<n;i++){
      const p={client:'192.0.2.1',domain:'fixture.example',type:'A',status:'NOERROR',filtered:false,answer:ips};
      mutate(p);
      const id=db.prepare('INSERT INTO dns_events(instance,fingerprint,occurrence,timestamp_ms,payload,enriched) VALUES (?,?,1,1000,?,1)')
        .run(instance,String(++fingerprint),JSON.stringify(p)).lastInsertRowid;
      for(let j=0;j<3;j++) store.insertAnswer.run(id,ips[j],'observed',JSON.stringify(destinations[j]));
    }
  }
  t.after(()=>{store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
  return {file,store,db,put,read:(input=filters,options={})=>readGeographyDetail(file,input,{limits:{...DETAIL_LIMITS,durationMs:500},...options})};
}
test('distinct country hits, same-IP conjunction and denominator before country selection',t=>{
  const f=fixture(t);f.put();f.put(1,()=>{},'other');
  const all=f.read();
  assert.equal(all.matchedQueries,1);assert.equal(all.countryHits,2);
  assert.equal(all.eligibleQueries,1);assert.equal(all.locatedQueries,1);
  assert.equal(f.read({...filters,country:'FR',asn:64502}).matchedQueries,0);
  const fr=f.read({...filters,country:'FR'});
  assert.equal(fr.asns.length,2);assert.equal(fr.eligibleQueries,1);
  assert.equal(fr.countryHits,1);assert.equal(fr.upstreamComplete,false);
  assert.equal(f.read({...filters,toMs:1000,fromMs:0}).matchedQueries,0);
});
test('independent source provenance accepts ASN-only and rejects absent ASN source',()=>{
  const q=d=>({destinations:[{provenance:'observed',asn:64500,...d}]});
  const match=compileGeographyFilters({asn:64500});
  assert(match(q({asnSource:'ASN'})));
  assert.equal(match(q({geoSource:'City'})),false);
});
test('snapshot isolation survives concurrent writer and is released on success and cancellation',t=>{
  const f=fixture(t);f.put();
  f.db.exec('PRAGMA busy_timeout=0');
  f.read(filters,{onSnapshot:()=>{
    f.db.exec('UPDATE dns_events SET enriched=0');
    assert.equal(f.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,1);
  }});
  assert.equal(f.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,0);
  assert.equal(f.read().pendingQueries,1);
  assert.throws(()=>f.read(filters,{cancelled:()=>true}),/detail-cancelled/);
  assert.equal(f.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,0);
});
test('N+1 events rejects before JSON filters, malformed data and elapsed time release snapshot',t=>{
  const f=fixture(t);f.put(3);
  assert.throws(()=>f.read({...filters,domain:'absent.example'},{limits:{...DETAIL_LIMITS,events:2}}),/event-budget/);
  assert.throws(()=>f.read(filters,{clock:(()=>{let n=0;return ()=>n+=100;})()}),/time-budget/);
  f.db.exec("UPDATE dns_events SET payload='invalid'");
  assert.throws(()=>f.read(),/detail-unavailable/);
  assert.equal(f.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,0);
});
test('byte, payload, answer, destination and output limits reject whole response',t=>{
  const f=fixture(t);f.put();
  for(const [key,value] of Object.entries({bytes:1,payload:1,answers:2,perEvent:2,destination:1,output:1})){
    assert.throws(()=>f.read(filters,{limits:{...DETAIL_LIMITS,durationMs:500,[key]:value}}),/budget/);
  }
  assert.throws(()=>f.read({...filters,segment:'lab'}),/unsupported/);
  assert.throws(()=>f.read({...filters,toMs:100000}),/window-budget/);
});
test('missing index fails closed and all planned paths are indexed',t=>{
  const f=fixture(t);
  for(const [key,sql] of Object.entries(DETAIL_SQL)){
    const plan=f.db.prepare('EXPLAIN QUERY PLAN '+sql).all(...(key==='ids'?['fixture',0,1]:[1]));
    assert(plan.every(row=>row.detail.includes('SEARCH')));
  }
  f.db.exec('DROP INDEX events_time');
  assert.throws(()=>f.read(),/detail-unavailable/);
});
test('worker off performs no IO, pressure refuses and on has no request queue',async t=>{
  const disabled=createGeographyDetail({file:'missing',enabled:false,mode:'continuous'});
  assert.equal((await disabled.read(filters)).error,'detail-disabled');
  const pressure=createGeographyDetail({enabled:true,mode:'continuous'});
  assert.equal((await pressure.read(filters)).error,'detail-pressure');
  const f=fixture(t);f.put();
  const worker=createGeographyDetail({file:f.file,enabled:true,mode:'continuous',available:()=>true});
  try {
    const first=worker.read(filters);
    assert.equal((await worker.read(filters)).error,'detail-busy');
    assert.equal((await first).result.matchedQueries,1);
    assert.equal((await worker.read(filters)).error,'detail-rate-limit');
  } finally {await worker.close();}
});

test('pending, blocked, inferred, unknown and exact budget boundaries remain explicit',t=>{
  const f=fixture(t);f.put(2);
  const baseline=f.read();
  const limits={...DETAIL_LIMITS,durationMs:500,events:2,answers:6,perEvent:3,bytes:baseline.jsonBytes};
  assert.equal(f.read(filters,{limits}).matchedQueries,2);
  assert.throws(()=>f.read(filters,{limits:{...limits,bytes:limits.bytes-1}}),/byte-budget/);
  assert.throws(()=>f.read(filters,{limits:{...limits,answers:5}}),/answer-budget/);
  assert.equal(f.read({...filters,country:'FR'}).denominatorCountryHits,4);
  f.db.exec("UPDATE dns_events SET enriched=0 WHERE id=1; UPDATE dns_answers SET provenance='inferred' WHERE event_id=2");
  const partial=f.read();
  assert.equal(partial.pendingQueries,1);assert.equal(partial.inferredQueries,1);
  assert.equal(partial.unknownQueries,2);assert.equal(partial.locatedQueries,0);
  assert.equal(f.read({...filters,country:'FR'}).matchedQueries,0);
});

test('blocked queries never acquire geography and pruning has no side effects on the schema',t=>{
 const f=fixture(t);f.put(1,p=>{p.filtered=true;});
 assert.equal(f.read().blockedQueries,1);
 assert.equal(f.read().eligibleQueries,0);
 assert.equal(f.read({...filters,country:'FR'}).matchedQueries,0);
 f.db.exec('PRAGMA foreign_keys=ON; DELETE FROM dns_events');
 assert.equal(f.read().candidates,0);
 assert.equal(f.db.prepare('PRAGMA user_version').get().user_version,3);
});

test('checkpoint gaps are read in the same snapshot with unknown upstream completeness',t=>{
 const f=fixture(t);f.put();
 f.db.prepare('INSERT INTO checkpoints VALUES (?,?)').run('fixture',JSON.stringify({gaps:[{from:1000,to:1000},{from:31000,to:31000}]}));
 const result=f.read();
 assert.equal(result.coverage,'gapped');assert.equal(result.knownGapCount,1);
 assert.equal(result.trend,null);assert.equal(result.upstreamComplete,false);
 assert.equal(result.coverageCategoriesOverlap,true);
});
test('invalid input records and oversized checkpoint refuse instead of fabricating empty results',t=>{
 const f=fixture(t);f.put();
 f.db.prepare('INSERT INTO checkpoints VALUES (?,?)').run('fixture',' '.repeat(65537));
 assert.throws(()=>f.read(),/checkpoint-budget/);
 f.db.exec('DELETE FROM checkpoints');
 f.db.exec("UPDATE dns_events SET payload=json_set(payload,'$.client',3)");
 assert.throws(()=>f.read(),/data-invalid/);
});
test('real worker cancellation acknowledges release before another request',async t=>{
 const f=fixture(t);f.put();
 const service=createGeographyDetail({file:f.file,enabled:true,mode:'continuous',available:()=>true});
 try {
   const abort=new AbortController();
   const task=service.read(filters,{signal:abort.signal});
   abort.abort();
   assert.equal((await task).error,'detail-cancelled');
   f.db.exec('PRAGMA busy_timeout=0');
   assert.equal(f.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,0);
 }finally{await service.close();}
});
test('watchdog terminates an unresponsive worker before admitting new work',async t=>{
 const service=createGeographyDetail({file:'unused',enabled:true,mode:'continuous',available:()=>true,
   workerUrl:new URL('data:text/javascript,setInterval(()=>{},1000)')});
 try{
   assert.equal((await service.read(filters)).error,'detail-time-budget');
   assert.equal((await service.read(filters)).error,'detail-rate-limit');
 }finally{await service.close();}
});

test('destination filter unknown count is separate from known mismatches',t=>{
 const f=fixture(t);f.put();
 f.db.exec("UPDATE dns_answers SET destination=json_remove(destination,'$.asnSource')");
 const unknown=f.read({...filters,asn:64500});
 assert.equal(unknown.filterUnknownQueries,1);assert.equal(unknown.matchedQueries,0);
 const contradicted=f.read({...filters,country:'IT',asn:64500});
 assert.equal(contradicted.filterUnknownQueries,0);assert.equal(contradicted.matchedQueries,0);
});
