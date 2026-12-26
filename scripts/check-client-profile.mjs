import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ClientHistoryStore} from '../server/client-history-store.js';import {ClientHistoryAccumulator} from '../server/client-history-accumulator.js';import {createClientHistoryService} from '../server/client-history-service.js';
import {readClientProfile,rankClientProfile,normalizeClientProfileRequest} from '../server/client-history-profile.js';import {canonicalNetworkQuery} from '../server/network-history-data.js';import {clientPatternKey,CLIENT_REGISTRY_IDLE_MS,CLIENT_HISTORY_LIMITS as L} from '../server/client-history-data.js';
const H=3600000,NOW=Date.UTC(2026,11,17,12,0,30),hour=Math.floor(NOW/H),address='192.0.2.1';
const destinations=()=>['FR','JP'].map((countryCode,i)=>({ip:['1.1.1.1','8.8.8.8'][i],provenance:'observed',countryCode,geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture',asnVersion:'test-1',organization:'Org '+i}));

test('closed and open exclusion coverage remain separate, keep valid IP metrics and prevent exact comparisons',t=>{
 const f=fixture(t);f.save(hour-1,pattern(),3);f.save(hour,pattern(),2);f.cover();f.store.noteSourceExclusion(hour-1);f.store.noteSourceExclusion(hour);
 const p=f.profile({includeOpen:true});assert.equal(p.metrics.queries,3);assert.equal(p.coverage.state,'gapped');assert.deepEqual(p.coverage.sourceCoverage.exclusionHours,[hour-1]);assert.equal(p.coverage.sourceCoverage.excludedQueries,null);assert.deepEqual(p.recent.sourceCoverage.exclusionHours,[hour]);assert.equal(p.previousPeriod.state,'unavailable');assert.equal(p.identity.sharedSourceState,'unknown');assert.equal(p.activity.at(-1).queries,3);
 const filtered=f.profile({filters:{country:'JP'},includeOpen:false});assert.equal(filtered.metrics.queries,3);assert.deepEqual(filtered.coverage.sourceCoverage.exclusionHours,[hour-1]);assert.equal(filtered.recent.sourceCoverage,null);
});
function pattern({client=address,domain='fixture.example',filtered=false,known=true,assignment=null,answers=destinations()}={}){return {client,domain,assignment,filteringKnown:known,acquisitionMode:'live',network:canonicalNetworkQuery({instance:'fixture',client,domain,recordType:'A',status:'NOERROR',filtered,destinations:answers})};}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-client-profile-')),file=path.join(dir,'client-history.sqlite');let at=NOW,ticket=1;const store=new ClientHistoryStore(file,'fixture',{now:()=>at});const services=[];t.after(async()=>{for(const s of services)await s.close({clean:true});store.close({clean:false});fs.rmSync(dir,{recursive:true});});return {file,store,setNow:v=>at=v,
 save(h,p=pattern(),count=1){const firstMs=h*H+1000,recent=Array.from({length:Math.min(count,8)},(_,i)=>({id:ticket+count-1-i,timestampMs:firstMs,patternKey:clientPatternKey(p)}));store.beginHour(h,1);store.writeHour(h,1,{patterns:count?[{pattern:p,count,firstMs,lastMs:firstMs}]:[],recent},{receipts:count?[[ticket,ticket+count-1]]:[]});ticket+=count;},
 cover(){store.db.prepare('UPDATE state SET observing_since=?').run((hour-48)*H);for(let h=hour-48;h<hour;h++)if(!store.db.prepare('SELECT 1 FROM hours WHERE hour=?').get(h))this.save(h,pattern(),0);},
 profile(request={},options={}){return readClientProfile(store,new ClientHistoryAccumulator(store,{now:()=>at}),{client:address,includeOpen:false,...request},{now:()=>at,...options});},
 service(options={}){const s=createClientHistoryService({file,instance:'fixture',enabled:true,mode:'continuous',available:()=>true,now:()=>at,...options});services.push(s);return s;}};}

test('profile request canonicalizes mapped IP and IDN/root filters; unsupported scopes are explicit',()=>{
 assert.equal(normalizeClientProfileRequest({client:'::ffff:192.0.2.1',filters:{domain:'BÜCHER.Example.'}},'fixture').filters.domain,'xn--bcher-kva.example');assert.equal(normalizeClientProfileRequest({client:address,filters:{domain:'.'}},'fixture').filters.domain,'.');
 for(const input of [{},{client:'host.fixture'},{client:address,includeOpen:'true'},{client:address,instance:'other'},{client:address,window:'30d'},{client:address,filters:{client:'other'}}])assert.throws(()=>normalizeClientProfileRequest(input,'fixture'),/invalid-request/);assert.throws(()=>normalizeClientProfileRequest({client:address,window:'7d'},'fixture'),/outside-retention/);
});
test('multi-destination weights deduplicate each country, ASN and configured provider independently',t=>{
 const f=fixture(t),ds=destinations();ds.push({...ds[0],ip:'9.9.9.9'});f.save(hour-1,pattern({answers:ds}),1000000);const r=f.profile({}, {groups:[{id:'one',name:'One provider',asns:[64500,64501]}]});assert.equal(r.metrics.queries,1000000);assert.equal(r.rankings.countries.rows.length,2);assert(r.rankings.countries.rows.every(c=>c.hits===1000000));assert.equal(r.rankings.providers.rows[0].hits,1000000);assert(r.rankings.asns.rows.every(a=>a.hits===1000000));assert.deepEqual(r.rankings.asns.rows[0].sources,['ASN fixture']);assert.equal(r.recent.events.length,8);assert.equal(r.identity.deviceIdentityKnown,false);assert.equal(r.identity.sharedSourceState,'unknown');assert.equal(f.store.db.isTransaction,false);
});
test('ASN evidence survives missing GeoIP and provider groups fall back to sourced organizations',t=>{
 const f=fixture(t);f.save(hour-1,pattern({answers:[{...destinations()[0],geoSource:null}]}));const r=f.profile();assert.equal(r.rankings.countries.distinct,0);assert.equal(r.metrics.unlocatedQueries,1);assert.equal(r.rankings.asns.rows[0].key,'64500');assert.equal(r.rankings.providers.rows[0].kind,'observed-organization');assert.equal(r.metrics.unknownAsnQueries,0);
});
test('conjunctions must match one destination; unavailable segmentation stays unknown',t=>{
 const f=fixture(t);f.save(hour-1,pattern(),3);const r=f.profile({filters:{country:'FR',asn:64501}});assert.equal(r.metrics.queries,0);assert.equal(r.metrics.excludedQueries,3);const unknown=f.profile({filters:{segment:'lan'}});assert.equal(unknown.metrics.queries,0);assert.equal(unknown.metrics.unknownFilterQueries,3);const noFilter=f.profile();assert.equal(noFilter.metrics.unavailableSegmentQueries,3);assert.equal(noFilter.segments[0].assignment,null);
});
test('blocked and unknown filtering are in query/domain counts but cannot invent network hits',t=>{
 const f=fixture(t);f.save(hour-1,pattern({filtered:true}),2);f.save(hour-2,pattern({known:false}),3);f.save(hour-3,pattern(),4);const r=f.profile();assert.equal(r.metrics.queries,9);assert.equal(r.rankings.domains.rows[0].hits,9);assert.equal(r.metrics.knownFilteringQueries,6);assert.equal(r.metrics.unknownFilteringQueries,3);assert.equal(r.metrics.blockedQueries,2);assert.equal(r.metrics.blockedRate,2/6);assert.equal(r.rankings.countries.rows[0].hits,4);
});
test('missing hours are null activity; observed client absence is zero without proof of being offline',t=>{
 const f=fixture(t);f.save(hour-1,pattern({client:'192.0.2.2'}),1);const r=f.profile();assert.equal(r.activity.at(-1).queries,0);assert.equal(r.activity[0].queries,null);assert.equal(r.coverage.missingHours,23);assert.equal(r.coverage.clientAbsentHours,1);assert.equal(r.coverage.absenceProvesDeviceOffline,false);assert.equal(r.registry.record,null);assert.equal(r.previousPeriod.state,'unavailable');
});
test('complete captured periods allow a trend, while gaps or warm-up cannot produce a delta',t=>{
 const f=fixture(t);f.save(hour-1,pattern(),4);f.save(hour-25,pattern(),2);assert.equal(f.profile().previousPeriod.state,'unavailable');f.cover();const r=f.profile();assert.equal(r.previousPeriod.state,'ready');assert.equal(r.previousPeriod.deltaQueries,2);assert.equal(r.coverage.upstreamComplete,false);f.store.noteLoss(hour-25,hour-25);assert.equal(f.profile().previousPeriod.state,'unavailable');f.store.noteLoss(hour-1,hour-1);assert.throws(()=>f.profile(),/incomplete-hour/);
});
test('new countries consult all eligible countries before top-ten, using registry independent of domain filter',t=>{
 const f=fixture(t),codes=['FR','JP','IT','DE','GB','US','CA','BR','AU','NZ','ES'];f.save(hour-25,pattern({domain:'old.example',answers:[destinations()[0]]}));f.save(hour-1,pattern({answers:codes.map((countryCode,i)=>({...destinations()[0],ip:'1.1.1.'+(i+1),countryCode}))}));const r=f.profile({filters:{domain:'fixture.example'}});assert.equal(r.rankings.countries.distinct,11);assert.equal(r.rankings.countries.rows.length,10);assert.equal(r.newCountries.count,10);assert(!r.newCountries.countries.some(c=>c.code==='FR'));assert.equal(r.newCountries.upstreamFirstEver,false);assert.equal(r.newCountries.scope,'client-observation-registry-independent-of-filters');
});
test('registry unavailable is not a fabricated new-country date',t=>{
 const f=fixture(t);f.save(hour-1);f.store.db.exec("DELETE FROM first_seen WHERE country='FR'");assert.equal(f.profile().newCountries.state,'unavailable');assert.equal(f.profile().newCountries.count,null);
});
test('open hour is a separate optional snapshot; pending current hour does not erase closed activity',t=>{
 const f=fixture(t);f.save(hour-1);f.save(hour,pattern({domain:'current.example'}));const r=f.profile({includeOpen:true});assert.equal(r.metrics.queries,1);assert.equal(r.period.currentHourExcluded,true);assert.equal(r.recent.events[0].domain,'current.example');assert.equal(r.recent.openHourIncluded,true);f.store.beginHour(hour,2);const pending=f.profile({includeOpen:true});assert.equal(pending.metrics.queries,1);assert.equal(pending.recent.openHourIncluded,false);assert.equal(pending.recent.openHourUnavailableReason,'client-history-incomplete-hour');assert.equal(pending.recent.events[0].domain,'fixture.example');
});
test('a filtered recent list explicitly samples retained events instead of claiming all matching latest events',t=>{
 const f=fixture(t);f.save(hour-1,pattern({domain:'other.example'}),20);f.save(hour-2,pattern(),3);const r=f.profile({filters:{domain:'fixture.example'}});assert.equal(r.recent.completeForFilters,false);assert.equal(r.recent.selection,'filtered-from-retained-eight-per-client-hour');assert.equal(r.recent.events.length,3);assert(r.recent.events.every(e=>e.domain==='fixture.example'));
});
test('pattern, association, row, cooperative deadline and cancellation caps refuse whole profiles',t=>{
 const f=fixture(t);f.save(hour-1);f.save(hour-2);const current=f.store.readClientHours(address,hour-24,hour),request={client:address};for(const options of [{maxPatterns:1},{maxAssociations:0},{maxRows:0}])assert.throws(()=>rankClientProfile(current,null,null,{instance:'fixture',request,...options}),/budget/);assert.throws(()=>f.profile({}, {cancelled:()=>true}),/cancelled/);let at=0;assert.throws(()=>f.profile({}, {clock:()=>at+=20}),/time-budget/);
});
test('real 129-ASN selection is refused instead of returning an apparently complete prefix',t=>{
 const f=fixture(t);for(let batch=0;batch<3;batch++)f.save(hour-1-batch,pattern({answers:Array.from({length:batch===2?1:64},(_,i)=>({...destinations()[0],ip:'1.1.1.'+(i+1),asn:64500+batch*64+i}))}));assert.throws(()=>f.profile({}, {clock:()=>0}),/row-budget/);
});
test('profile SQL budget is cumulative across current, previous and optional open reads',t=>{
 const f=fixture(t);f.save(hour-1);const read=f.store.readClientHours.bind(f.store),limits=[];f.store.readClientHours=(client,from,to,options)=>{limits.push(options.maxBytes);const r=read(client,from,to,options);if(limits.length===1)r.readBytes=L.readBytes-65536-1;else throw Object.assign(Error('client-history-read-budget'),{code:'client-history-read-budget'});return r;};assert.throws(()=>f.profile(),/read-budget/);assert.equal(limits[1],1);assert.equal(f.store.db.isTransaction,false);
});
test('writer handover during profile assembly is refused rather than mixing owners',t=>{
 const f=fixture(t);f.save(hour-1);const read=f.store.readClientHours.bind(f.store);let once=true;f.store.readClientHours=(...args)=>{const r=read(...args);if(once){once=false;f.store.db.exec("UPDATE state SET owner='other-owner'");}return r;};assert.throws(()=>f.profile(),/stale-writer/);
});
test('real oversized selected SQL payload is refused before JSON decoding and releases its reader',t=>{
 const f=fixture(t);f.save(hour-3,pattern(),0);f.store.db.prepare('INSERT INTO client_hours VALUES(?,?,?,?,?)').run(address,hour-3,'x'.repeat(L.readBytes),L.readBytes,'invalid');assert.throws(()=>f.profile({}, {clock:()=>0}),/read-budget/);assert.equal(f.store.db.isTransaction,false);assert.equal(f.store.db.prepare('SELECT length(payload) n FROM client_hours').get().n,L.readBytes);
});
test('directory pagination is indexed and deterministic for tied times, with idle expiry and no device claim',t=>{
 const f=fixture(t);for(const client of ['192.0.2.1','192.0.2.2','2001:db8::1'])f.store.db.prepare('INSERT INTO clients VALUES(?,?,?)').run(client,NOW,NOW);const first=f.store.directory({limit:2});assert.equal(first.totalActive,3);assert.equal(first.rows.length,2);assert.equal(first.deviceIdentityKnown,false);assert.equal(first.snapshotConsistentAcrossPages,false);const next=f.store.directory({limit:2,after:first.next});assert.equal(next.rows.length,1);assert.equal(next.next,null);assert.equal(new Set([...first.rows,...next.rows].map(r=>r.client)).size,3);assert.equal(f.store.db.isTransaction,false);assert.match(f.store.db.prepare('EXPLAIN QUERY PLAN SELECT client FROM clients WHERE last_ms>? ORDER BY last_ms DESC,client LIMIT 3').all(0).map(r=>r.detail).join(' '),/clients_last/);f.setNow(NOW+CLIENT_REGISTRY_IDLE_MS);assert.equal(f.store.directory().totalActive,0);
});
test('directory rejects invalid limits/cursors and corrupt identities without loading unbounded client text',t=>{
 const f=fixture(t);for(const input of [{limit:0},{limit:65},{query:'host'},...['bad',false,0,[],{client:address,lastMs:-1},{client:'host',lastMs:1},{client:address,lastMs:1,extra:true}].map(after=>({after}))])assert.throws(()=>f.store.directory(input));f.store.db.prepare('INSERT INTO clients VALUES(?,?,?)').run('x'.repeat(100000),NOW,NOW);assert.throws(()=>f.store.directory(),/registry-corrupt/);assert.equal(f.store.db.isTransaction,false);
});
test('off service never opens a directory/profile worker; real worker returns scoped profile and pages',async t=>{
 const f=fixture(t),off=f.service({enabled:false});assert.equal((await off.profile({client:address})).error,'client-history-disabled');assert.equal((await off.directory()).error,'client-history-disabled');assert.equal(off.stats().starts,0);f.save(hour-1);f.store.close();const s=f.service();const directory=await s.directory({limit:1});assert.equal(directory.result.rows[0].client,address);const profile=await s.profile({client:'::ffff:192.0.2.1',includeOpen:false});assert(!profile.error,profile.error);assert.equal(profile.result.client,address);assert.equal(profile.result.metrics.queries,1);assert.equal((await s.profile({client:address,window:'7d'})).error,'client-history-outside-retention');await s.close({clean:true});assert.equal(s.stats().workerAlive,false);
});
