import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { canonicalNetworkQuery, encodeNetworkPattern } from '../server/network-history-data.js';
import { canonicalGeographyCohort } from './geography-cohorts-prototype.mjs';
import { NetworkHistoryStore, openNetworkHistory, NETWORK_HOUR as H } from '../server/network-history-store.js';
import { readNetworkHistory, NETWORK_READ_SQL } from '../server/network-history-reader.js';
import { StorageHealth } from '../server/storage-health.js';
const BASE=Date.UTC(2026,11,13,12),hour=BASE/H;
function pattern(asn=64500,extra={}){
 return canonicalNetworkQuery({instance:'fixture',client:'192.0.2.1',domain:'private.example',recordType:'A',status:'NOERROR',filtered:false,
  destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn,asnSource:'ASN fixture',organization:'Fixture'},
   {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',asn:64502,asnSource:'ASN fixture',organization:'Japan network'}],...extra});
}
function fixture(t,options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-history-')),file=path.join(dir,'network-history.sqlite');
 let now=BASE,store;
 const open=()=>store=new NetworkHistoryStore(file,{instance:'fixture',now:()=>now,clock:()=>0,...options});
 open();
 t.after(()=>{try{store.close();}catch{}for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 return {dir,file,get store(){return store;},setNow:value=>now=value,
 reopen(clean=true){store.close({clean});open();},
 read:(filters={},opts={})=>readNetworkHistory(file,{instance:'fixture',fromMs:BASE,toMs:BASE+H,...filters},{now:()=>now,clock:()=>0,...opts})};
}
test('network encoding matches measured reducer, canonicalizes property order and omits PII',()=>{
 const input={instance:'fixture',client:'192.0.2.1',domain:'host.local',recordType:'a',status:'noerror',filtered:false,destinations:[
  {ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'ASN fixture'}]};
 const p=canonicalNetworkQuery(input);
 assert.deepEqual(p,canonicalGeographyCohort(input,{scope:'network'}));
 assert.equal(encodeNetworkPattern(p),encodeNetworkPattern(Object.fromEntries(Object.entries(p).reverse())));
 assert.doesNotMatch(encodeNetworkPattern(p),/192.0.2.1|host.local|1.1.1.1/);
 assert.throws(()=>encodeNetworkPattern({...p,domain:'secret.example'}));
});
test('factory stays off without literal opt-in/continuous/geography and missing read never creates a DB',t=>{
 const f=fixture(t),fresh=path.join(f.dir,'disabled.sqlite');
 for(const opts of [{},{enabled:true},{enabled:'true',mode:'continuous',geographyEnabled:true},{enabled:true,mode:'live-only',geographyEnabled:true}]){
  assert.equal(openNetworkHistory(fresh,{instance:'fixture',...opts}),null);assert(!fs.existsSync(fresh));
 }
 assert.throws(()=>readNetworkHistory(fresh,{instance:'fixture',fromMs:BASE,toMs:BASE+H},{now:()=>BASE+H}));assert(!fs.existsSync(fresh));
});
test('absolute snapshots retry idempotently and share dictionary across hours without crossing IP conjunctions',t=>{
 const f=fixture(t);f.setNow(BASE+2*H);const p=pattern();
 f.store.writeHour(hour,[{pattern:p,count:3}]);f.store.writeHour(hour,[{pattern:p,count:3}]);
 f.store.writeHour(hour+1,[{pattern:p,count:5}]);
 let value=f.read({toMs:BASE+2*H,country:'FR',asn:64500});
 assert.equal(value.matchedQueries,8);assert.equal(value.rows.length,1);assert.equal(value.rows[0].hours.length,2);
 assert.equal(value.rows[0].query.destinations.length,1);assert.equal(value.rows[0].query.destinations[0].countryCode,'FR');
 assert.equal(f.read({toMs:BASE+2*H,country:'FR',asn:64502}).matchedQueries,0);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM patterns').get().n,1);
 assert.equal(f.store.db.prepare('SELECT refs FROM patterns').get().refs,2);
 f.reopen();assert.equal(f.read({toMs:BASE+2*H}).matchedQueries,8);
});
test('schema and instance mismatch refuse existing data without rewriting it',t=>{
 const f=fixture(t);f.store.close({clean:true});const before=fs.readFileSync(f.file);
 assert.throws(()=>new NetworkHistoryStore(f.file,{instance:'other'}),/instance/);assert.deepEqual(fs.readFileSync(f.file),before);
 const other=path.join(f.dir,'other.sqlite'),db=new DatabaseSync(other);db.exec('PRAGMA user_version=9;CREATE TABLE sentinel(n);INSERT INTO sentinel VALUES(1)');db.close();
 const saved=fs.readFileSync(other);assert.throws(()=>new NetworkHistoryStore(other,{instance:'fixture'}),/schema/);assert.deepEqual(fs.readFileSync(other),saved);
});
test('rejected input persists a pending marker, valid retry clears it and incomplete capture cannot be cleared',t=>{
 const f=fixture(t,{limits:{hourPatterns:1}});f.setNow(BASE+H);
 f.store.writeHour(hour,[{pattern:pattern(),count:2}]);
 assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(),count:2},{pattern:pattern(64501),count:1}]),/write-budget/);
 assert.throws(()=>f.read(),/pending-write/);
 f.store.writeHour(hour,[{pattern:pattern(),count:3}]);assert.equal(f.read().matchedQueries,3);
 f.store.writeHour(hour,[],{incomplete:true,skipped:9});assert.throws(()=>f.read(),/incomplete/);
 f.store.writeHour(hour,[{pattern:pattern(),count:3}]);assert.throws(()=>f.read(),/incomplete/);
 assert.equal(f.store.db.prepare('SELECT skipped FROM hours WHERE hour=?').get(hour).skipped,9);
 f.reopen(false);assert.throws(()=>f.read(),/incomplete/);
});
test('SQL write error rolls back dictionary/counts and reader sees refusal until explicit retry',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:2}]);
 const before=f.store.db.prepare('SELECT * FROM state').get();
 f.store.db.exec("CREATE TRIGGER fail_count BEFORE INSERT ON hour_counts BEGIN SELECT RAISE(ABORT,'synthetic failure');END");
 assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(64501),count:7}]),/synthetic failure/);
 const after=f.store.db.prepare('SELECT * FROM state').get();assert.deepEqual(after,before);
 assert.equal(f.store.db.prepare('SELECT hits FROM hour_counts').get().hits,2);assert.throws(()=>f.read(),/pending-write/);
 f.store.db.exec('DROP TRIGGER fail_count');f.store.writeHour(hour,[{pattern:pattern(64501),count:7}]);assert.equal(f.read().matchedQueries,7);
});
test('snapshot read pins only its short lifetime; writer fails quickly, then succeeds after release or cancellation',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:2}]);
 const value=f.read({}, {onSnapshot:()=>assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(),count:7}]),error=>(error.errcode&255)===5)});
 assert.equal(value.matchedQueries,2);f.store.writeHour(hour,[{pattern:pattern(),count:7}]);assert.equal(f.read().matchedQueries,7);
 let cancelled=false;assert.throws(()=>f.read({}, {cancelled:()=>cancelled,onSnapshot:()=>{cancelled=true;}}),/cancelled/);
 f.store.writeHour(hour,[{pattern:pattern(),count:8}]);assert.equal(f.read().matchedQueries,8);
});
test('unclean recovery preserves durable counts and marks uncertain capture, with no raw tables or replay',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:4}]);f.store.markPending(hour);
 f.reopen(false);const value=f.read();assert.equal(value.matchedQueries,4);assert.equal(value.coverage,'gapped');
 assert(value.captureUncertaintyHours>0);assert.equal(f.store.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'dns_%'").get().n,0);
 assert.equal(f.store.db.prepare('SELECT pending FROM hours WHERE hour=?').get(hour).pending,0);
});
test('read limits and unsupported dimensions refuse whole output; index plan has bounded range plus point lookup',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:1},{pattern:pattern(64501),count:2}]);
 for(const limits of [{readPatterns:1},{readReferences:1},{readBytes:1},{payloadBytes:1},{outputBytes:1}])assert.throws(()=>f.read({}, {limits}),/budget|data/);
 for(const filter of [{client:'x'},{domain:'x.example'},{segment:'x'},{fromMs:BASE+1},{toMs:BASE+2*H}])assert.throws(()=>f.read(filter),/filter-unavailable|window/);
 const plan=f.store.db.prepare('EXPLAIN QUERY PLAN '+NETWORK_READ_SQL.counts).all(hour,hour+1,65537).map(r=>r.detail).join('\n');
 assert.match(plan,/SEARCH hour_counts USING INDEX .*hour>\? AND hour<\?/);assert.doesNotMatch(plan,/SCAN hour_counts|TEMP B-TREE/);
});
test('storage pressure defers before marker and bounded retention releases only expired references',t=>{
 let state='healthy';const f=fixture(t,{storageHealth:{sample:()=>({state,freeBytes:100,minFreeBytes:0}),invalidate(){}}});f.setNow(BASE+H);
 f.store.writeHour(hour,[{pattern:pattern(),count:1}]);state='critical';
 assert.throws(()=>f.store.writeHour(hour+1,[{pattern:pattern(),count:2}]),/storage-pressure/);
 assert(!f.store.db.prepare('SELECT 1 FROM hours WHERE hour=?').get(hour+1));
 f.setNow(BASE+170*H);const report=f.store.prune({maxReferences:1,maxPatterns:1});
 assert.deepEqual(report,{references:1,patterns:1});assert.equal(f.store.db.prepare('SELECT refs,key_bytes,patterns FROM state').get().refs,0);
});
test('SQLITE_FULL leaves marker and durable snapshot intact, then recovers after capacity restored',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:2}]);
 const pages=f.store.db.prepare('PRAGMA page_count').get().page_count;f.store.db.exec('PRAGMA max_page_count='+pages);
 const many=Array.from({length:200},(_,i)=>({pattern:pattern(65000+i),count:1}));
 assert.throws(()=>f.store.writeHour(hour,many),error=>(error.errcode&255)===13);
 assert.equal(f.store.db.prepare('SELECT hits FROM hour_counts').get().hits,2);assert.throws(()=>f.read(),/pending-write/);
 f.store.db.exec('PRAGMA max_page_count=8192');f.store.writeHour(hour,many);assert.equal(f.read().matchedQueries,200);
 assert.equal(f.store.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
});
test('new writer fences old writer and quota includes network DB auxiliaries before activation',t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:2}]);
 const next=new NetworkHistoryStore(f.file,{instance:'fixture',now:()=>BASE+H,clock:()=>0});
 try{assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(),count:9}]),/writer-replaced/);next.writeHour(hour,[{pattern:pattern(),count:3}]);}
 finally{next.close();}
 const health=new StorageHealth(path.join(f.dir,'analytics.sqlite'),10*1024**2,0),sample=health.sample();
 assert(sample.projectionFiles.find(file=>file.name==='network-history.sqlite').usedBytes>0);
 assert.equal(sample.usedBytes,sample.projectionBytes);
});
test('killed writer rolls back snapshot while committed pending marker becomes capture uncertainty',async t=>{
 const f=fixture(t);f.setNow(BASE+H);f.store.writeHour(hour,[{pattern:pattern(),count:2}]);f.store.close({clean:true});
 const child=spawn(process.execPath,['scripts/network-history-crash-worker.mjs',f.file,String(BASE+H),String(hour)],{windowsHide:true});
 const exited=once(child,'exit');let output='',errors='',timer;
 child.stderr.on('data',data=>errors+=data);const ready=new Promise(resolve=>child.stdout.on('data',data=>{output+=data;if(output.includes('READY'))resolve();}));
 try{
  await Promise.race([ready,exited.then(()=>{throw Error(errors||'Crash worker exited early');}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Crash startup timeout')),10000);})]);
  assert(fs.statSync(f.file+'-journal').size>512);child.kill('SIGKILL');await exited;
 }finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}}
 f.reopen(false);const value=f.read();assert.equal(value.matchedQueries,2);assert.equal(value.coverage,'gapped');
 assert.equal(f.store.db.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.equal(f.store.db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('pattern cap allows replacing an unreferenced key; prevalidation and cooperative time limits fail closed',t=>{
 let tick=0;const f=fixture(t,{clock:()=>tick,limits:{patterns:1,durationMs:1}});f.setNow(BASE+H);
 f.store.writeHour(hour,[{pattern:pattern(),count:1}]);f.store.writeHour(hour,[{pattern:pattern(64501),count:2}]);assert.equal(f.read().matchedQueries,2);
 assert.equal(f.store.db.prepare('SELECT patterns FROM state').get().patterns,1);
 f.store.clock=()=>{tick+=2;return tick;};assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(64501),count:3}]),/time-budget/);
 assert.throws(()=>f.read(),/pending-write/);f.store.clock=()=>0;f.store.writeHour(hour,[{pattern:pattern(64501),count:3}]);
 let readTick=0;assert.throws(()=>f.read({}, {clock:()=>{readTick+=2;return readTick;},limits:{durationMs:1}}),/time-budget/);
 f.store.writeHour(hour,[{pattern:pattern(64501),count:4}]);assert.equal(f.read().matchedQueries,4);
 assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(),count:1},{pattern:pattern(64501),count:1}]),/pattern-budget/);
 assert.equal(f.store.db.prepare('SELECT hits FROM hour_counts').get().hits,4);
});
test('active byte guard refuses a write without altering the durable data',t=>{
 const f=fixture(t,{limits:{activeBytes:1024}});f.setNow(BASE+H);
 assert.throws(()=>f.store.writeHour(hour,[{pattern:pattern(),count:1}]),/active-budget/);
 assert.equal(f.store.db.prepare('SELECT count(*) n FROM hour_counts').get().n,0);assert.throws(()=>f.read(),/pending-write/);
 assert(f.store.db.prepare('PRAGMA max_page_count').get().max_page_count<=8192);
});


test('prevalidation avoids per-pattern file stats while transaction growth still rolls back atomically',t=>{
 const f=fixture(t,{clock:()=>0});f.setNow(BASE+H);
 const original=f.store.activeBytes.bind(f.store);let samples=0;
 f.store.activeBytes=()=>{samples++;return original();};
 f.store.writeHour(hour,Array.from({length:64},(_,i)=>({pattern:pattern(64000+i),count:1})));
 assert(samples<16,'Metadata work must not grow one sample per prevalidated pattern');assert.equal(f.read().matchedQueries,64);
 f.store.activeBytes=original;f.store.writeHour(hour,[{pattern:pattern(),count:1}]);
 f.store.activeBytes=()=>f.store.db.prepare('SELECT count(*) n FROM hour_counts').get().n>=32?f.store.limits.activeBytes+1:original();
 assert.throws(()=>f.store.writeHour(hour,Array.from({length:64},(_,i)=>({pattern:pattern(64000+i),count:1}))),/active-budget/);
 assert.equal(f.store.db.prepare('SELECT sum(hits) n FROM hour_counts').get().n,1);assert.throws(()=>f.read(),/pending-write/);
 f.store.activeBytes=original;f.store.writeHour(hour,[{pattern:pattern(),count:2}]);assert.equal(f.read().matchedQueries,2);
});
