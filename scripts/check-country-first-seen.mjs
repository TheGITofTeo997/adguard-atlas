import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AnalyticsStore } from '../server/analytics-store.js';
import { ContinentRollups } from '../server/continent-rollups.js';
import { CountryFirstSeen } from '../server/country-first-seen.js';
const START=Date.UTC(2026,11,13,12);
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-first-seen-'));let now=START,state='healthy',n=0;
 let store;
 const open=()=>{store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));store.firstSeen=new CountryFirstSeen(path.join(dir,'first.sqlite'),{instance:'fixture',maxPending:100,now:()=>now,storageHealth:{sample:()=>({state})}});};
 open();
 t.after(()=>{store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 return {get store(){return store;},advance:ms=>{now+=ms;},pressure:value=>{state=value;},reopen(){store.close();open();},
 put(codes,{mode='live',at=now,filtered=false,inferred=false}={}){
  const ips=codes.map((_,i)=>['1.1.1.1','8.8.8.8','9.9.9.9'][i]);
  const entry={timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'fixture',domain:'name-'+(++n)+'.example',type:'A',answer:ips,filtered};
  store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode}});
  const id=store.pending().at(-1).id;
  store.complete(id,codes.map((code,i)=>({ip:ips[i],destination:{countryCode:code,geoSource:'Fixture'}})),inferred);
  return id;
 }};
}
test('deduplicates countries, updates last seen, persists and preserves ledger v3',t=>{
 const f=fixture(t);const id=f.put(['FR','FR','JP']);
 assert.equal(f.store.firstSeen.snapshot().rows.length,2);
 f.advance(1000);f.put(['FR']);
 const row=f.store.firstSeen.snapshot().rows.find(row=>row.code==='FR');
 assert.equal(row.firstMs,START);assert.equal(row.lastMs,START+1000);assert.equal(row.newLiveAt,START);
 assert.equal(f.store.complete(id,[]),false);
 f.reopen();assert.deepEqual(f.store.firstSeen.snapshot().rows.find(row=>row.code==='FR'),row);
 assert.equal(f.store.firstSeen.snapshot().observingSince,START);
 assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version,3);
});
test('historical and unknown acquisition seed history without retrospective new indicators',t=>{
 const f=fixture(t);f.put(['FR'],{mode:'backfill',at:START-10000});f.put(['FR']);
 f.put(['IT'],{mode:'unknown',at:START-5000});
 f.put(['JP']);f.put(['JP'],{mode:'backfill',at:START-1000});
 assert(f.store.firstSeen.snapshot().rows.every(row=>row.newLiveAt===null));
 assert.equal(f.store.firstSeen.snapshot().upstreamComplete,false);
});
test('blocked/inferred/unknown territory have no country and storage pressure never rolls back M0',t=>{
 const f=fixture(t);f.put(['FR'],{filtered:true});f.put(['FR'],{inferred:true});f.put(['ZZ']);
 assert.equal(f.store.firstSeen.snapshot().rows.length,0);
 f.put(['JP']);f.pressure('degraded');f.store.firstSeen.flush();
 assert.equal(f.store.firstSeen.snapshot().durable,false);assert.equal(f.store.pendingEvents,0);
 assert(f.store.firstSeen.snapshot().storageErrorSinceStart);
 f.pressure('healthy');f.store.firstSeen.flush();assert(f.store.firstSeen.snapshot().durable);
});
test('failed enrichment leaves first-seen unchanged, retry succeeds and pruning discards pending identities',t=>{
 const f=fixture(t);
 const entry={timestamp:new Date(START),timestampRaw:new Date(START).toISOString(),domain:'retry.example',client:'fixture',type:'A',answer:['1.1.1.1']};
 f.store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 f.store.db.exec("CREATE TRIGGER fail BEFORE UPDATE ON dns_events BEGIN SELECT RAISE(ABORT,'rollback'); END");
 assert.throws(()=>f.store.complete(1,[{ip:'1.1.1.1',destination:{countryCode:'FR',geoSource:'Fixture'}}]),/rollback/);
 assert.equal(f.store.firstSeen.snapshot().rows.length,0);
 f.store.db.exec('DROP TRIGGER fail');
 f.store.complete(1,[{ip:'1.1.1.1',destination:{countryCode:'FR',geoSource:'Fixture'}}]);
 assert.equal(f.store.firstSeen.snapshot().rows.length,1);
 f.store.firstSeen.admit([{id:999,mode:'live'}]);f.store.firstSeen.discardPending();
 assert.equal(f.store.firstSeen.pending.size,0);
});

test('real pruning cannot reuse a stale admission and the minimal registry outlives raw retention',t=>{
 const f=fixture(t);f.put(['FR']);
 const entry={timestamp:new Date(START),timestampRaw:new Date(START+1).toISOString(),domain:'pending.example',client:'fixture',type:'A',answer:['1.1.1.1']};
 f.store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 assert.equal(f.store.firstSeen.pending.size,1);
 f.advance(3*86400000);
 f.store.prune({rawDays:1,rollupDays:7,pruningEnabled:true},START+3*86400000);
 assert.equal(f.store.firstSeen.pending.size,0);
 f.put(['JP'],{mode:'backfill'});
 assert.equal(f.store.firstSeen.snapshot().rows.find(row=>row.code==='JP').newLiveAt,null);
 assert(f.store.firstSeen.snapshot().rows.find(row=>row.code==='FR'));
});
test('sidecar write failure leaves M0 committed and dirty country rows recover on later flush',t=>{
 const f=fixture(t);f.put(['FR','JP']);
 f.store.firstSeen.db.exec('PRAGMA query_only=ON');f.store.firstSeen.flush();
 assert.equal(f.store.pendingEvents,0);assert.equal(f.store.firstSeen.snapshot().durable,false);
 assert.equal(f.store.firstSeen.db.prepare('SELECT count(*) n FROM first_seen').get().n,0);
 f.store.firstSeen.db.exec('PRAGMA query_only=OFF');f.store.firstSeen.flush();
 assert.equal(f.store.firstSeen.db.prepare('SELECT count(*) n FROM first_seen').get().n,2);
});

test('first-seen and continent projections can consume the same committed multi-IP event independently',t=>{
 const f=fixture(t);f.store.continents=new ContinentRollups(':memory:',{instance:'fixture',maxPending:100,now:()=>START});
 f.put(['FR','FR','JP']);
 assert.equal(f.store.firstSeen.snapshot().rows.length,2);
 const continent=f.store.continents;continent.now=()=>START+60000;
 assert.equal(continent.snapshot('24h').totalHits,2);
 assert.equal(f.store.pendingEvents,0);
});

test('private addresses and unobserved lookup results do not seed territory history',t=>{
 const f=fixture(t);
 const entry={timestamp:new Date(START),timestampRaw:new Date(START).toISOString(),client:'fixture',domain:'private.example',type:'A',answer:['10.0.0.1']};
 f.store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}});
 f.store.complete(1,[{ip:'10.0.0.1',destination:{countryCode:'FR',geoSource:'Fixture'}},{ip:'8.8.8.8',destination:{countryCode:'JP',geoSource:'Fixture'}}]);
 assert.equal(f.store.firstSeen.snapshot().rows.length,0);
});
