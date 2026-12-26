import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {SegmentHistoryStore} from '../server/segment-history-store.js';import {SegmentHistoryAccumulator} from '../server/segment-history-accumulator.js';import {createSegmentHistoryService} from '../server/segment-history-service.js';import {upgradeSegmentHistorySchema} from '../server/segment-history-schema.js';import {normalizeSegmentReceipts,addSegmentReceipt,hasSegmentReceipt,segmentReceiptCount} from '../server/segment-history-receipts.js';import {canonicalNetworkQuery} from '../server/network-history-data.js';
const NOW=Date.UTC(2026,11,14,12,0,30),H=3600000,hour=Math.floor(NOW/H);
function pattern(domain='fixture.example') {return {assignment:{version:1,revision:1,scope:'prepared-observed-source',segmentId:'lan',status:'assigned',reason:'configured-cidr',name:'LAN',color:'#123456'},domain,filteringKnown:true,acquisitionMode:'live',network:canonicalNetworkQuery({instance:'fixture',client:'192.0.2.1',domain,recordType:'A',status:'NOERROR',filtered:false,destinations:['FR','JP'].map((countryCode,i)=>({ip:['1.1.1.1','8.8.8.8'][i],provenance:'observed',countryCode,geoSource:'Fixture',asnSource:'Fixture-ASN',asn:64500+i}))})};}
const event=(id,timestampMs=NOW,p=pattern())=>({id,timestampMs,mode:'live',pattern:p});
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segment-service-')),file=path.join(dir,'segment-history.sqlite'),services=[],stores=[];let at=NOW;const service=(options={})=>{if(options.workerUrl?.searchParams.has('mode'))fs.writeFileSync(file+'.fixture-mode',options.workerUrl.searchParams.get('mode'));const s=createSegmentHistoryService({file,instance:'fixture',enabled:true,segmentsEnabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>at,...options});services.push(s);return s;};const store=()=>{const s=new SegmentHistoryStore(file,'fixture',{now:()=>at});stores.push(s);return s;};t.after(async()=>{for(const s of services)await s.close();for(const s of stores)s.close({clean:false});fs.rmSync(dir,{recursive:true});});return {file,dir,service,store,setNow(value){at=value;}};}
async function exited(service){const end=Date.now()+3000;while(service.stats().workerAlive&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.equal(service.stats().workerAlive,false);}

test('compressed receipts merge out-of-order IDs exactly without filling holes or overflowing safe counters',()=>{
 let ranges=normalizeSegmentReceipts([]);for(const id of [1,3,7,2,6,5])ranges=addSegmentReceipt(ranges,id).ranges;assert.deepEqual(ranges,[[1,3],[5,7]]);assert.equal(hasSegmentReceipt(ranges,4),false);assert.equal(addSegmentReceipt(ranges,3).duplicate,true);assert.equal(segmentReceiptCount([[1,100],[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]]),101);
 assert.throws(()=>normalizeSegmentReceipts([[1,1],[2,2]]));assert.throws(()=>normalizeSegmentReceipts(Array.from({length:2049},(_,i)=>[i*2+1,i*2+1])));
});
test('atomic receipts match weighted counts, cannot regress and survive complete store restart',t=>{
 const f=fixture(t),s=f.store();s.beginHour(hour,1);assert.throws(()=>s.writeHour(hour,1,[{pattern:pattern(),count:2}],{receipts:[[1,1]]}),/receipt-count/);s.writeHour(hour,1,[{pattern:pattern(),count:2}],{receipts:[[1,2]]});s.close();const next=f.store();assert.deepEqual(next.loadHour(hour).receipts,[[1,2]]);next.beginHour(hour,2);assert.throws(()=>next.writeHour(hour,2,[{pattern:pattern(),count:2}],{receipts:[[3,4]]}),/receipt-regression/);
});
test('v1 schema migration preserves snapshots, and failed migration rolls back ALTER and version',t=>{
 const f=fixture(t),s=f.store();s.beginHour(hour,1);s.writeHour(hour,1,[{pattern:pattern(),count:4}]);s.close();let db=new DatabaseSync(f.file);db.exec('ALTER TABLE hours DROP COLUMN receipts;ALTER TABLE state DROP COLUMN ticket_next;PRAGMA user_version=1');
 const proxy=new Proxy(db,{get(target,key){if(key==='exec')return sql=>{if(sql==='PRAGMA user_version=3')throw Error('synthetic migration fault');return target.exec(sql);};const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 assert.throws(()=>upgradeSegmentHistorySchema(proxy,'fixture'),/synthetic migration fault/);assert.equal(db.prepare('PRAGMA user_version').get().user_version,1);assert(!db.prepare('PRAGMA table_info(hours)').all().some(c=>c.name==='receipts'));db.close();
 const upgraded=f.store();assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version,3);assert.equal(upgraded.readHours(hour,hour+1).hours[0].rows[0].count,4);assert.equal(upgraded.loadHour(hour).receipts,null);
 const a=new SegmentHistoryAccumulator(upgraded,{now:()=>NOW});assert.equal(a.record([event(9)]).skipped,1);assert.throws(()=>upgraded.readHours(hour,hour+1),/incomplete-hour/);
});
test('accumulator deduplicates all answers as one event and retains two bounded hours',t=>{
 const f=fixture(t),s=f.store(),a=new SegmentHistoryAccumulator(s,{now:()=>NOW});let r=a.record([event(3),event(1),event(2),event(2)]);assert.equal(r.accepted,3);assert.equal(r.duplicates,1);assert.equal(r.durability,'worker-memory-pending');assert.throws(()=>s.readHours(hour,hour+1),/pending/);a.flush(true);assert.deepEqual(s.loadHour(hour).receipts,[[1,3]]);assert.equal(s.readHours(hour,hour+1).hours[0].rows[0].count,3);assert.equal(a.buffers.size,2);
});
test('bad descriptors or declared loss invalidate the whole hour without a prefix',t=>{
 const f=fixture(t),s=f.store(),a=new SegmentHistoryAccumulator(s,{now:()=>NOW}),other=pattern('other.example');other.assignment.name='Conflicting';const r=a.record([event(1),event(2,NOW,other)]);assert.equal(r.skipped,1);assert.equal(r.incompleteHours,1);assert.throws(()=>s.readHours(hour,hour+1),/incomplete-hour/);
});
test('disabled, pressure, cancelled and packet-budget admissions never start a worker or create a DB',async t=>{
 const f=fixture(t);for(const options of [{enabled:false},{segmentsEnabled:false},{geographyEnabled:false},{mode:'live-only'},{available:()=>false}]){const s=f.service(options);assert((await s.start()).error);assert.equal(s.stats().starts,0);}const s=f.service(),abort=new AbortController();abort.abort();assert.equal((await s.start({signal:abort.signal})).outcome,'not-started');assert.equal((await s.ingest(Array(3000).fill(event(1)))).outcome,'not-started');assert.equal(fs.existsSync(f.file),false);
});
test('real worker RAM ACK differs from durable flush; clean restart deduplicates persisted IDs',async t=>{
 const f=fixture(t);let s=f.service();assert.equal((await s.start()).result.ready,true);assert.equal((await s.ingest([event(1),event(2),event(1)])).result.accepted,2);assert.equal((await s.readHours(hour,hour+1)).error,'segment-history-pending');assert.equal((await s.tick({force:true})).result.flushed,1);assert.equal((await s.readHours(hour,hour+1)).result.hours[0].rows[0].count,2);await s.close({clean:true});
 s=f.service();assert.equal((await s.ingest([event(1),event(3)])).result.duplicates,1);await s.tick({force:true});assert.equal((await s.readHours(hour,hour+1)).result.hours[0].rows[0].count,3);assert.equal(s.stats().queued,0);
});
test('lost durable flush ACK is unknown to caller but explicit restart/retry cannot double count',async t=>{
 const f=fixture(t),s=f.service({deadlineMs:500,workerUrl:new URL('./segment-history-worker-fixture.mjs?mode=lost-tick-ack',import.meta.url)});await s.start();await s.ingest([event(1)]);const result=await s.tick({force:true});assert.equal(result.error,'segment-history-worker-timeout');assert.equal(result.outcome,'unknown');await exited(s);assert.equal(s.stats().starts,1);assert.equal(s.stats().uncertainWrites,true);
 const next=f.service();assert.equal((await next.ingest([event(1)])).result.duplicates,1);await next.tick({force:true});assert.equal((await next.readHours(hour,hour+1)).result.hours[0].rows[0].count,1);
});
test('lost RAM ACK recovers pending as incomplete, rather than replaying unknown accepted events',async t=>{
 const f=fixture(t),s=f.service({deadlineMs:500,workerUrl:new URL('./segment-history-worker-fixture.mjs?mode=lost-ingest-ack',import.meta.url)});await s.start();assert.equal((await s.ingest([event(1)])).outcome,'unknown');await exited(s);const next=f.service();assert.equal((await next.ingest([event(1)])).result.skipped,1);assert.equal((await next.readHours(hour,hour+1)).error,'segment-history-incomplete-hour');
});
test('one active/one queued bound, close discards queued mutations and waits for real worker exit',async t=>{
 const f=fixture(t),s=f.service({deadlineMs:500,workerUrl:new URL('./segment-history-worker-fixture.mjs?mode=pending-stall',import.meta.url)});await s.start();const active=s.ingest([event(1)]),queued=s.ingest([event(2)]);assert.equal((await s.ingest([event(3)])).error,'segment-history-worker-busy');const closing=s.close({clean:true});assert.equal((await queued).outcome,'not-started');assert.equal((await active).outcome,'unknown');await closing;assert.equal(s.stats().workerAlive,false);assert.equal(s.stats().starts,1);
});
test('active cancellation after durable pending leaves an explicitly incomplete hour',async t=>{
 const f=fixture(t),s=f.service({deadlineMs:2000,workerUrl:new URL('./segment-history-worker-fixture.mjs?mode=pending-stall',import.meta.url)});await s.start();const abort=new AbortController(),pending=s.ingest([event(1)],null,{signal:abort.signal});const end=Date.now()+1500;while(!fs.existsSync(f.file+'.pending')&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.equal(fs.existsSync(f.file+'.pending'),true);abort.abort();assert.equal((await pending).error,'segment-history-cancelled');await exited(s);const next=f.service();assert.equal((await next.readHours(hour,hour+1)).error,'segment-history-incomplete-hour');
});

test('receipt fragmentation and pattern caps invalidate the complete hour',t=>{
 const f=fixture(t),s=f.store(),a=new SegmentHistoryAccumulator(s,{now:()=>NOW});for(let i=0;i<2048;i+=32)a.record(Array.from({length:32},(_,j)=>event((i+j)*2+1)));assert.equal(a.record([event(4097)]).skipped,1);assert.throws(()=>s.readHours(hour,hour+1),/incomplete-hour/);
 const second=fixture(t),db=second.store(),other=new SegmentHistoryAccumulator(db,{now:()=>NOW});for(let i=0;i<512;i+=32)other.record(Array.from({length:32},(_,j)=>event(i+j+1,NOW,pattern('domain'+(i+j)+'.example'))));assert.match(other.stats().lastError,/pattern-or-byte-budget/);assert.throws(()=>db.readHours(hour,hour+1),/incomplete-hour/);
});
test('RAM failure refuses reads even when durable gap marking is blocked',t=>{
 const f=fixture(t),s=f.store(),a=new SegmentHistoryAccumulator(s,{now:()=>NOW});a.record([event(1)]);a.flush(true);s.beginHour=()=>{throw Error('synthetic blocked storage');};s.markGap=()=>{throw Error('synthetic blocked storage');};assert.equal(a.record([event(2)]).skipped,1);assert.throws(()=>a.assertReadable(hour,hour+1),/incomplete-hour/);assert.equal(s.readHours(hour,hour+1).hours[0].rows[0].count,1);f.setNow(NOW+2*H);a.now=()=>NOW+2*H;a.recent();assert.equal(a.buffers.has(hour),false);assert.throws(()=>a.assertReadable(hour,hour+1),/incomplete-hour/);
});
test('backfill/time gates ignore unsupported input without recording a false zero hour; rollover stays bounded',t=>{
 const f=fixture(t),s=f.store();let now=NOW;const a=new SegmentHistoryAccumulator(s,{now:()=>now});assert.equal(a.record([{...event(1),mode:'backfill'},event(2,NOW-120001)]).ignored,2);a.flush(true);assert.equal(s.readHours(hour,hour+1).missingHours,1);
 a.record([event(3,NOW-60000),event(4)]);assert.equal(a.flush(true).flushed,2);now=NOW+H;f.setNow(now);a.record([event(5,now)]);assert.equal(a.buffers.size,2);a.flush(true);assert.equal(s.readHours(hour+1,hour+2).hours[0].rows[0].count,1);
});
test('worker quota includes its own DB and failed close cannot flush through critical storage',async t=>{
 const f=fixture(t),ledger=path.join(f.dir,'analytics.sqlite');fs.writeFileSync(ledger,Buffer.alloc(80));const s=f.service({storage:{analyticsFile:ledger,quotaBytes:200000,minFreeBytes:0}});await s.start();assert.equal((await s.ingest([event(1)])).result.accepted,1);fs.writeFileSync(ledger,Buffer.alloc(200000));const result=await s.close({clean:true});assert.equal(result.closed,true);assert.equal(result.error,'segment-history-storage-pressure');const restored=f.store();assert.throws(()=>restored.readHours(hour,hour+1),/incomplete-hour/);
});

test('declared old loss is marked in one bounded transaction and remains refused after buffer eviction',t=>{const f=fixture(t),s=f.store();s.beginHour(hour-3,1);s.writeHour(hour-3,1,[{pattern:pattern(),count:1}],{receipts:[[1,1]]});const a=new SegmentHistoryAccumulator(s,{now:()=>NOW});a.record([],{fromHour:hour-3,toHour:hour});assert.throws(()=>s.readHours(hour-3,hour-2),/incomplete-hour/);assert.throws(()=>a.assertReadable(hour-3,hour-2),/incomplete-hour/);});

test('quota guard refuses a filename outside the registered projection scope before opening it',async t=>{const f=fixture(t),ledger=path.join(f.dir,'analytics.sqlite'),other=path.join(f.dir,'unregistered.sqlite');fs.writeFileSync(ledger,Buffer.alloc(80));const service=f.service({file:other,storage:{analyticsFile:ledger,quotaBytes:1000000,minFreeBytes:0}});assert.equal((await service.start()).error,'segment-history-storage-scope');await exited(service);assert.equal(fs.existsSync(other),false);});

test('projection tickets remain disjoint after restart and ledger row-ID reuse',async t=>{
 const f=fixture(t);let s=f.service();const a=(await s.reserveTickets()).result;assert.deepEqual(a,{first:1,last:65536});await s.ingest([event(a.first)]);await s.tick({force:true});await s.close({clean:true});
 s=f.service();const b=(await s.reserveTickets()).result;assert.equal(b.first,a.last+1);assert.equal((await s.ingest([event(b.first)])).result.accepted,1);await s.tick({force:true});const rows=(await s.readHours(hour,hour+1)).result.hours[0].rows;assert.equal(rows.reduce((n,r)=>n+r.count,0),2);
});
test('ticket reservations honor writer fence, transaction rollback, pressure and safe exhaustion',t=>{
 const f=fixture(t),s=f.store(),before=s.state().last_flush;assert.deepEqual(s.reserveTickets(),{first:1,last:65536});assert.equal(s.state().last_flush,before);
 const reader=new DatabaseSync(f.file);reader.exec('BEGIN');reader.prepare('SELECT * FROM state').get();assert.throws(()=>s.reserveTickets());assert.equal(s.db.isTransaction,false);reader.exec('ROLLBACK');reader.close();assert.equal(s.state().ticket_next,65537);
 s.db.prepare('UPDATE state SET ticket_next=?').run(Number.MAX_SAFE_INTEGER-1);assert.throws(()=>s.reserveTickets(),/ticket-exhausted/);assert.equal(s.state().ticket_next,Number.MAX_SAFE_INTEGER-1);const next=f.store();assert.throws(()=>s.reserveTickets(),/stale-writer/);next.storageHealth={assertWritable(){throw Error('pressure');}};assert.throws(()=>next.reserveTickets(),/pressure/);next.storageHealth=null;
});
test('v2 ticket migration is bounded, preserves receipt hash and allocates above legacy IDs',t=>{
 const f=fixture(t),s=f.store();s.beginHour(hour,1);s.writeHour(hour,1,[{pattern:pattern(),count:2}],{receipts:[[1,1],[900000,900000]]});const old=s.db.prepare('SELECT hash FROM hours').get().hash;s.close();const db=new DatabaseSync(f.file);db.exec('ALTER TABLE state DROP COLUMN ticket_next;PRAGMA user_version=2');db.close();const n=f.store();assert.equal(n.db.prepare('SELECT hash FROM hours').get().hash,old);assert.equal(n.reserveTickets().first,900001);assert.equal(n.readHours(hour,hour+1).hours[0].rows[0].count,2);
});
test('declared loss is durable before rollover can flush an affected dirty old buffer',t=>{
 const f=fixture(t),s=f.store(),a=new SegmentHistoryAccumulator(s,{now:()=>NOW});a.record([event(1)]);const operations=[],write=s.writeHour.bind(s),loss=s.noteLoss.bind(s);s.writeHour=(...args)=>{operations.push('write');return write(...args);};s.noteLoss=(...args)=>{operations.push('loss');return loss(...args);};f.setNow(NOW+2*H);a.now=()=>NOW+2*H;a.record([],{fromHour:hour,toHour:hour});assert.deepEqual(operations,['loss']);assert.throws(()=>s.readHours(hour,hour+1),/incomplete-hour/);assert.equal(s.state().last_flush,NOW);
});
