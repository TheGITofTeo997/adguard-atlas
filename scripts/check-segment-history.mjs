import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {spawnSync} from 'node:child_process';
import {SegmentHistoryStore} from '../server/segment-history-store.js';import {canonicalSegmentHour,SEGMENT_HOUR as H,SEGMENT_HISTORY_LIMITS as L} from '../server/segment-history-data.js';import {canonicalNetworkQuery} from '../server/network-history-data.js';
const NOW=Date.UTC(2026,11,14,12),hour=NOW/H;
const assignment={version:1,revision:1,scope:'prepared-observed-source',segmentId:'lan',status:'assigned',reason:'configured-cidr',name:'LAN',color:'#123456'};
function packet(count=2,domain='fixture.example',codes=['FR']){
 const network=canonicalNetworkQuery({instance:'fixture',client:'192.0.2.1',domain,recordType:'A',status:'NOERROR',filtered:false,destinations:codes.map((code,i)=>({ip:['1.1.1.1','8.8.8.8','9.9.9.9'][i],provenance:'observed',countryCode:code,geoSource:'Fixture',geoVersion:'v1',asn:64500+i,organization:'Fixture Org',asnSource:'Fixture-ASN',asnVersion:'v1'}))});
 return [{pattern:{assignment:{...assignment},domain,filteringKnown:true,acquisitionMode:'live',network},count}];
}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segment-history-')),file=path.join(dir,'segment-history.sqlite');let at=NOW;const stores=[];const open=(extra={})=>{const store=new SegmentHistoryStore(file,'fixture',{now:()=>at,...extra});stores.push(store);return store;};t.after(()=>{for(const s of stores)s.close({clean:false});fs.rmSync(dir,{recursive:true});});return {dir,file,open,setNow(value){at=value;}};}
const code=(action,wanted)=>assert.throws(action,error=>error.code===wanted);
function save(store,h,sequence,rows){store.beginHour(h,sequence);return store.writeHour(h,sequence,rows);}

test('canonical pattern retains independent same-destination evidence, no client/IP/CIDR and deterministic property ordering',()=>{
 const rows=packet(2,'fixture.example',['FR','JP']),a=canonicalSegmentHour(rows,'fixture');
 const reordered=rows.map(({pattern,count})=>({count,pattern:Object.fromEntries(Object.entries(pattern).reverse())}));assert.equal(canonicalSegmentHour(reordered,'fixture').payload,a.payload);
 const p=a.rows[0].pattern;assert.equal(p.network.client,null);assert.equal(p.network.domain,null);assert.equal(p.network.destinations[0].geoSource,'Fixture');assert.equal(p.network.destinations[0].asnSource,'Fixture-ASN');assert.equal(p.network.destinations.length,2);
 assert.doesNotMatch(a.payload,/192\.0\.2\.1|1\.1\.1\.1|cidrs|clientIp/);
});
test('invalid patterns, non-live modes, domains, count overflow, fanout and byte budgets refuse whole packet',()=>{
 for(const edit of [p=>{p.acquisitionMode='backfill';},p=>{p.network.client='private';},p=>{p.network.instance='other';},p=>{p.domain='https://token@private.example';},p=>{p.domain='UPPER.example';},p=>{p.domain='a'.repeat(64)+'.example';},p=>{p.network.localDomain=true;}]){const rows=packet();edit(rows[0].pattern);assert.throws(()=>canonicalSegmentHour(rows,'fixture'));}
 code(()=>canonicalSegmentHour([...packet(),...packet()],'fixture'),'segment-history-duplicate-pattern');
 code(()=>canonicalSegmentHour([{...packet()[0],count:0}],'fixture'),'segment-history-invalid-count');
 code(()=>canonicalSegmentHour([...packet(Number.MAX_SAFE_INTEGER),...packet(1,'other.example')],'fixture'),'segment-history-count-budget');
 code(()=>canonicalSegmentHour(Array.from({length:513},(_,i)=>packet(1,'d'+i+'.example')[0]),'fixture'),'segment-history-pattern-budget');
 code(()=>canonicalSegmentHour(Array.from({length:512},(_,i)=>packet(1,'d'+i+'.example')[0]),'fixture'),'segment-history-payload-budget');
});
test('absolute hourly snapshots are idempotent and monotone, ACK retry cannot clear a newer pending sequence',t=>{
 const f=fixture(t),s=f.open();code(()=>s.writeHour(hour-1,1,packet()),'segment-history-not-pending');
 save(s,hour-1,1,packet());assert.equal(s.beginHour(hour-1,1).duplicate,true);assert.equal(s.writeHour(hour-1,1,packet()).duplicate,true);
 s.beginHour(hour-1,2);assert.equal(s.writeHour(hour-1,1,packet()).duplicate,true);code(()=>s.readHours(hour-1,hour),'segment-history-pending');
 code(()=>s.writeHour(hour-1,2,packet(1)),'segment-history-count-regression');code(()=>s.writeHour(hour-1,1,packet(3)),'segment-history-sequence-conflict');code(()=>s.writeHour(hour-1,3,packet(3)),'segment-history-sequence');
 s.writeHour(hour-1,2,packet(3));assert.equal(s.readHours(hour-1,hour).hours[0].rows[0].count,3);assert.equal(s.firstSeen('lan','FR').firstHour,hour-1);
});
test('known first/last country hour is stable across revisions, blocked/unknown filtering and Unassigned do not invent first seen',t=>{
 const s=fixture(t).open();save(s,hour-2,1,packet(5));const next=packet(3,'other.example',['FR','JP']);next[0].pattern.assignment.revision=2;next[0].pattern.assignment.name='Renamed';save(s,hour-1,1,next);
 assert.equal(s.firstSeen('lan','FR').firstHour,hour-2);assert.equal(s.firstSeen('lan','FR').lastHour,hour-1);assert.equal(s.firstSeen('lan','JP').firstHour,hour-1);
 let prior=[],sequence=0;
 for(const [id,edit]of [['blocked',p=>{p.network.filtered=true;}],['unknown',p=>{p.filteringKnown=false;}],['unassigned',p=>{p.assignment={...assignment,segmentId:null,status:'unassigned',reason:'invalid-address',name:'Unassigned',color:'#64748b'};}]]){const rows=packet(1,id+'.example',['US']);rows[0].pattern.assignment.segmentId=id;edit(rows[0].pattern);prior=[...prior,...rows];save(s,hour,++sequence,prior);}
 assert.equal(s.firstSeen('blocked','US'),null);assert.equal(s.firstSeen('unknown','US'),null);assert.equal(s.firstSeen('unassigned','US'),null);
});
test('restart preserves snapshots/registry, pending recovery refuses affected hour instead of stale prefix',t=>{
 const f=fixture(t);let s=f.open();save(s,hour-2,1,packet(4));s.beginHour(hour-1,1);s.close({clean:false});s=f.open();
 assert.equal(s.readHours(hour-2,hour-1).hours[0].rows[0].count,4);code(()=>s.readHours(hour-1,hour),'segment-history-incomplete-hour');assert.equal(s.firstSeen('lan','FR').firstHour,hour-2);assert.equal(s.state().uncertain_to,hour);
});
test('new owner fences old writer and foreign instance/schema are not overwritten',t=>{
 const f=fixture(t),first=f.open(),second=f.open();code(()=>first.beginHour(hour-1,1),'segment-history-stale-writer');save(second,hour-1,1,packet());
 code(()=>new SegmentHistoryStore(f.file,'other',{now:()=>NOW}),'segment-history-instance');assert.equal(second.readHours(hour-1,hour).hours[0].rows[0].count,2);
 const foreign=path.join(f.dir,'foreign.sqlite'),db=new DatabaseSync(foreign);db.exec("CREATE TABLE private(value TEXT);INSERT INTO private VALUES('preserved')");db.close();code(()=>new SegmentHistoryStore(foreign,'fixture',{now:()=>NOW}),'segment-history-schema');const reader=new DatabaseSync(foreign);assert.equal(reader.prepare('SELECT value FROM private').get().value,'preserved');reader.close();
});
test('snapshot read releases transaction before parsing, held reader makes writes roll back promptly',t=>{
 const f=fixture(t),s=f.open();save(s,hour-1,1,packet());s.readHours(hour-1,hour);assert.equal(s.db.isTransaction,false);
 const reader=new DatabaseSync(f.file);try{reader.exec('BEGIN');reader.prepare('SELECT * FROM hours').all();assert.throws(()=>s.beginHour(hour,1),/locked|busy/i);assert.equal(s.db.isTransaction,false);reader.exec('ROLLBACK');}finally{reader.close();}
 s.beginHour(hour,1);s.writeHour(hour,1,packet());assert.equal(s.readHours(hour,hour+1).hours.length,1);
});
test('pressure failure leaves sequence/payload unchanged and corrupt payload releases all locks on refusal',t=>{
 let pressure=false;const f=fixture(t),s=f.open({storageHealth:{assertWritable(){if(pressure)throw Error('synthetic pressure');},invalidate(){}}});save(s,hour-1,1,packet());pressure=true;assert.throws(()=>s.beginHour(hour-1,2),/synthetic pressure/);pressure=false;assert.equal(s.readHours(hour-1,hour).hours[0].sequence,1);
 s.db.prepare('UPDATE hours SET payload=? WHERE hour=?').run('[]',hour-1);code(()=>s.readHours(hour-1,hour),'segment-history-corrupt');assert.equal(s.db.isTransaction,false);
});
test('retention pruning is bounded, registry survives and range read is indexed with explicit missing/gap coverage',t=>{
 const f=fixture(t),s=f.open();for(let i=0;i<40;i++)save(s,hour-100+i,1,packet());f.setNow(NOW+200*H);assert.equal(s.prune(),32);assert.equal(s.db.prepare('SELECT count(*) n FROM hours').get().n,8);assert(s.firstSeen('lan','FR'));
 assert.match(s.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM hours WHERE hour>=? AND hour<? ORDER BY hour').all(hour-1,hour).map(r=>r.detail).join(' '),/INTEGER PRIMARY KEY/);
 const current=hour+200;s.markGap(current-1);const result=s.readHours(current-2,current);assert.equal(result.missingHours,1);assert.equal(result.coverage,'gapped');assert.equal(result.upstreamComplete,false);
 code(()=>s.prune(100),'segment-history-prune-budget');
});
test('read byte bound uses actual SQLite bytes even if cached byte column is corrupted',t=>{
 const s=fixture(t).open();save(s,hour-1,1,packet());s.db.prepare('UPDATE hours SET payload=?,bytes=0 WHERE hour=?').run('x'.repeat(L.readBytes+1),hour-1);code(()=>s.readHours(hour-1,hour),'segment-history-read-budget');assert.equal(s.db.isTransaction,false);
});
test('first-seen capacity failure rolls back country changes and the full hour snapshot together',t=>{
 const s=fixture(t).open();save(s,hour-2,1,packet());s.db.exec('BEGIN');const insert=s.db.prepare('INSERT INTO first_seen VALUES(?,?,?,?)');for(let i=0;i<L.firstSeen-1;i++)insert.run('seed'+i,'FR',hour-2,hour-2);s.db.exec('COMMIT');
 s.beginHour(hour-1,1);code(()=>s.writeHour(hour-1,1,packet(3,'other.example',['FR','JP'])),'segment-history-first-seen-budget');assert.equal(s.firstSeen('lan','FR').lastHour,hour-2);assert.equal(s.firstSeen('lan','JP'),null);assert.equal(s.db.prepare('SELECT sequence FROM hours WHERE hour=?').get(hour-1).sequence,0);
});
test('actual abrupt process exit rolls back uncommitted rows and recovers durable pending as incomplete',t=>{
 const f=fixture(t),s=f.open();save(s,hour-2,1,packet(7));s.close();const marker=path.join(f.dir,'crash-ready');
 const source="import fs from 'node:fs';import {SegmentHistoryStore} from "+JSON.stringify(new URL('../server/segment-history-store.js',import.meta.url).href)+";const s=new SegmentHistoryStore("+JSON.stringify(f.file)+",'fixture',{now:()=>"+NOW+"});s.beginHour("+(hour-1)+",1);fs.writeFileSync("+JSON.stringify(marker)+",'ready');s.db.exec('BEGIN IMMEDIATE');s.db.prepare('INSERT INTO hours(hour) VALUES(?)').run("+(hour-3)+");process.kill(process.pid,'SIGKILL');";
 const child=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8',windowsHide:true,timeout:10000});assert.equal(fs.readFileSync(marker,'utf8'),'ready');assert.notEqual(child.status,0);
 const restored=f.open();assert.equal(restored.db.prepare('SELECT 1 FROM hours WHERE hour=?').get(hour-3),undefined);assert.equal(restored.readHours(hour-2,hour-1).hours[0].rows[0].count,7);code(()=>restored.readHours(hour-1,hour),'segment-history-incomplete-hour');
});

test('same revision descriptors cannot conflict, Unassigned reasons remain distinct legitimate patterns',()=>{
 const a=packet(),b=packet(1,'other.example');b[0].pattern.assignment.name='Conflicting';code(()=>canonicalSegmentHour([...a,...b],'fixture'),'segment-history-assignment-conflict');
 const first=packet(),second=packet(1,'other.example');for(const rows of [first,second])rows[0].pattern.assignment={...assignment,segmentId:null,status:'unassigned',reason:'invalid-address',name:'Unassigned',color:'#64748b'};second[0].pattern.assignment.reason='no-matching-cidr';assert.equal(canonicalSegmentHour([...first,...second],'fixture').rows.length,2);
});
test('actual SQLite page cap rolls back payload/first-seen atomically and permits an explicit retry',t=>{
 const s=fixture(t).open();s.beginHour(hour-1,1);const pages=s.db.prepare('PRAGMA page_count').get().page_count;s.db.exec('PRAGMA max_page_count='+(pages+1));
 const rows=Array.from({length:50},(_,i)=>packet(1,'domain'+i+'.example')[0]);assert.throws(()=>s.writeHour(hour-1,1,rows),/full/i);assert.equal(s.db.isTransaction,false);assert.equal(s.firstSeen('lan','FR'),null);assert.equal(s.db.prepare('SELECT sequence FROM hours WHERE hour=?').get(hour-1).sequence,0);
 s.db.exec('PRAGMA max_page_count=8192');s.writeHour(hour-1,1,rows);assert.equal(s.readHours(hour-1,hour).hours[0].rows.length,50);
});
