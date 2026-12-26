import {spawn} from 'node:child_process';import {once} from 'node:events';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {SecurityFirstSeenStore as Store} from '../server/security-first-seen-store.js';
const START=Date.UTC(2026,0,1),W=300000,ns={version:1,instance:'fixture',scope:{kind:'instance',id:'fixture'},kind:'fqdn',includePrivate:false,pslSha256:null,ruleVersion:1};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-novelty-integration-')),file=path.join(dir,'security-first-seen.sqlite');let at=START+1,s;const f={dir,file,get s(){return s;},get at(){return at;},set:n=>at=n,open(extra={}){s?.close();return s=new Store({file,infoEnabled:true,instance:'fixture',owner:'fixture-owner',now:()=>at,...extra});},packet(values){const sequence=s.state().last_sequence+1,observations=values.map(value=>({namespace:ns,value,atMs:at,origin:'observed-query'}));return {sequence,mode:'live',observations,copies:{version:1,groups:observations.map((_,i)=>({indexes:[i],windows:[{fromMs:Math.floor(at/W)*W,count:1}]}))}};},seal(fromMs,copies=0){at=fromMs+W+120000;const state=s.state();return s.sealWindow({namespace:ns,expectedState:{generation:state.generation,lastSequence:state.last_sequence},candidate:{fromMs,toMs:fromMs+W,captureStartedAtMs:START+1,state:copies?'observed-copies':'captured-empty',readyForSeal:true,durable:false,completeTraffic:false,eligibleForAlert:false,admitted:copies,settled:copies,queries:copies,expected:copies,confirmed:copies,unknown:0,excluded:0,generation:copies?state.generation:null,source:{fromMs,toMs:fromMs+W,coverage:'observed',collector:'ready',state:'observed',reason:'captured-window',provenance:{scope:'captured-passive-cursor-windows',completeTraffic:false,fromCaptureStart:true,retained:true,pending:false,loss:false,intervals:1,reason:null,closed:true}}}});}};f.open();t.after(()=>{s?.close();const actual=fs.realpathSync(dir),relative=path.relative(fs.realpathSync(os.tmpdir()),actual);assert(relative&&!path.isAbsolute(relative)&&relative.split(path.sep).length===1&&relative.startsWith('atlas-novelty-integration-')&&!fs.lstatSync(dir).isSymbolicLink());fs.rmSync(actual,{recursive:true,force:true});});return f;}
function freeze5(f){f.s.close();fs.unlinkSync(f.file);const db=new DatabaseSync(f.file);try{db.exec(fs.readFileSync(new URL('../tests/fixtures/security-first-seen-v5.sql',import.meta.url),'utf8'));db.prepare('INSERT INTO state VALUES(1,?,?,?,?,?,1,NULL,NULL,NULL,0,0,0,0,0)').run('fixture','legacy-owner',28,START,START);}finally{db.close();}}
test('frozen5 upgrades atomically to7 without inventing novelty or changing M0',t=>{const f=fixture(t);freeze5(f);const s=f.open();assert.equal(s.snapshot().schemaVersion,7);assert.deepEqual({...s.snapshot().novelty},{rows:0,bytes:0,expired:0});assert.equal(s.snapshot().recoveryRows,0);assert.equal(s.snapshot().lastSequence,0);assert.equal(s.db.prepare('PRAGMA foreign_key_check').all().length,0);assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');});
test('schema6 migration failure rolls back DDL/version/owner and can be retried',t=>{const f=fixture(t);freeze5(f);const exec=DatabaseSync.prototype.exec;t.mock.method(DatabaseSync.prototype,'exec',function(sql){if(sql==='PRAGMA user_version=6')throw Error('novelty migration fixture');return exec.call(this,sql);});assert.throws(()=>f.open(),/novelty migration fixture/);t.mock.restoreAll();const db=new DatabaseSync(f.file);try{assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'novelty_%'").get().n,0);assert.equal(db.prepare('SELECT owner FROM state').get().owner,'legacy-owner');assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}finally{db.close();}assert.equal(f.open().snapshot().schemaVersion,7);});
test('migration refuses invalid receipt, settings and real BUSY before installing6',t=>{for(const kind of ['receipt','settings','busy']){const f=fixture(t);freeze5(f);const db=new DatabaseSync(f.file);try{if(kind==='receipt')db.exec('UPDATE state SET last_sequence=1');if(kind==='busy')db.exec('BEGIN IMMEDIATE');assert.throws(()=>f.open(kind==='settings'?{retentionDays:7}:{}));assert.equal(db.prepare('PRAGMA user_version').get().user_version,5);assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'novelty_%'").get().n,0);}finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}}});
test('ordinary warmup observations never fill the ticket cap or manufacture a baseline',t=>{const f=fixture(t);f.set(START+W);for(let n=0;n<8;n++)f.s.observeBatch(f.packet(Array.from({length:64},(_,i)=>`warm${n}-${i}.example`)));assert.equal(f.s.snapshot().entries,512);assert.equal(f.s.snapshot().novelty.rows,0);assert.equal(f.s.snapshot().lastSequence,8);});
test('mature capture atomically commits tickets, registry and receipt; duplicates, faults, cap and restart are explicit',async t=>{
 const f=fixture(t);for(let n=0;n<2016;n++)f.seal(START+W+n*W);f.set(START+W+2016*W+150000);

 f.s.close();
 for(const phase of ['before','after']){
  const copy=path.join(f.dir,'crash-'+phase+'.sqlite');fs.copyFileSync(f.file,copy);
  const child=spawn(process.execPath,['scripts/security-first-seen-novelty-crash-worker.mjs',copy,phase,String(f.at)],{windowsHide:true}),exited=once(child,'exit');let timer,stderr='',out='';child.stderr.on('data',c=>stderr+=c);
  try{
   const ready=new Promise(resolve=>child.stdout.on('data',c=>{out+=c;if(out.includes('READY'))resolve();}));
   await Promise.race([ready,exited.then(()=>{throw Error(stderr||'child exited');}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Novelty crash fixture timeout')),10000);})]);
   child.kill('SIGKILL');await exited;
   const recovered=new Store({file:copy,instance:'fixture',owner:'new-owner',now:()=>f.at});
   try{assert.equal(recovered.snapshot().entries,phase==='after'?1:0);assert.equal(recovered.snapshot().lastSequence,phase==='after'?1:0);assert.equal(recovered.snapshot().novelty.rows,phase==='after'?1:0);assert.equal(recovered.receipt()?.sequence??0,phase==='after'?1:0);if(phase==='after')assert.equal(recovered.noveltyQueue.page().items[0].state,'interrupted-pending');assert.equal(recovered.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}finally{recovered.close();}
  }finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}}
 }
 f.open();
 const packet=f.packet(['new.example']);
 f.s.db.exec("CREATE TRIGGER reject_receipt BEFORE INSERT ON receipt BEGIN SELECT RAISE(ABORT,'receipt fixture');END");assert.throws(()=>f.s.observeBatch(packet),/receipt fixture/);assert.equal(f.s.snapshot().novelty.rows,0);assert.equal(f.s.snapshot().entries,0);assert.equal(f.s.snapshot().lastSequence,0);f.s.db.exec('DROP TRIGGER reject_receipt');
 const r=f.s.observeBatch(packet);assert.equal(r.sequence,1);assert.equal(f.s.snapshot().novelty.rows,1);assert.equal(f.s.noveltyQueue.page().items[0].value,'new.example');assert(f.s.observeBatch(packet).duplicate);assert.equal(f.s.snapshot().novelty.rows,1);
 const late=f.packet(['new.example']);late.observations[0].atMs=f.at-60000;assert.equal(f.s.observeBatch(late).known,1);assert(f.s.noveltyQueue.page().items[0].firstMs>f.s.get(ns,'new.example').record.firstMs);assert.equal(f.s.noveltyQueue.page().eligibleForAlert,false);
 f.s.observeBatch(f.packet(Array.from({length:63},(_,i)=>`a${i}.example`)));f.s.observeBatch(f.packet(Array.from({length:64},(_,i)=>`b${i}.example`)));f.s.observeBatch(f.packet(Array.from({length:64},(_,i)=>`c${i}.example`)));f.s.observeBatch(f.packet(Array.from({length:64},(_,i)=>`d${i}.example`)));assert.equal(f.s.snapshot().novelty.rows,256);const seq=f.s.snapshot().lastSequence;assert.equal(f.s.receipt().sequence,seq);
 assert.throws(()=>f.s.observeBatch(f.packet(['overflow.example'])),/novelty-budget/);assert.equal(f.s.snapshot().lastSequence,seq);assert.equal(f.s.receipt().sequence,seq);assert.equal(f.s.get(ns,'overflow.example').state,'not-recorded');assert.equal(f.s.snapshot().entries,256);
 f.open({owner:'next-owner'});assert.equal(f.s.noveltyQueue.page().items[0].state,'interrupted-pending');assert.equal(f.s.snapshot().novelty.rows,256);
 const state=f.s.state(),expectedState={generation:state.generation,lastSequence:state.last_sequence};
 const select=after=>f.s.selectNovelty({after,expectedState});
 assert.throws(()=>select('BAD'),/invalid-selection/);
 assert.throws(()=>f.s.selectNovelty({after:null,expectedState:{...expectedState,lastSequence:0}}),/selection-conflict/);
 let checks=0;
 assert.throws(()=>f.s.selectNovelty({after:null,expectedState},{cancelled:()=>++checks===4}),/cancelled/);
 assert.equal(f.s.snapshot().novelty.rows,256);
 const page=select(null);
 assert.equal(page.checked,4);
 assert.equal(page.retired.length,4);
 assert(page.retired.every(r=>r==='ticket-interrupted'));
 assert.equal(page.candidate,null);
 assert.equal(page.after.length,64);
 const next=select(page.after);
 assert(next.after>page.after);
 assert.equal(f.s.snapshot().novelty.rows,248);
 f.s.noveltyQueue.check();
 const plan=f.s.db.prepare('EXPLAIN QUERY PLAN SELECT key FROM novelty_pending WHERE key>? ORDER BY key LIMIT 5').all(page.after);
 assert(plan.some(r=>r.detail.includes('SEARCH')));
 assert(!plan.some(r=>/SCAN |TEMP B-TREE/.test(r.detail)));
 f.set(f.at+86400000);assert.equal(f.s.prune().removedNovelty.expired,16);assert.equal(f.s.snapshot().novelty.expired,16);assert.equal(f.s.snapshot().novelty.rows,232);assert.equal(f.s.db.isTransaction,false);
});

function freeze6(f){f.s.close();fs.unlinkSync(f.file);const db=new DatabaseSync(f.file);try{db.exec(fs.readFileSync(new URL('../tests/fixtures/security-first-seen-v6.sql',import.meta.url),'utf8'));db.prepare('INSERT INTO state VALUES(1,?,?,?,?,?,1,NULL,NULL,NULL,0,0,0,0,0)').run('fixture','legacy-owner',28,START,START);}finally{db.close();}}
test('frozen6 migrates under a single lock, preserves owner on DDL failure and refuses bad counters',t=>{
 for(const kind of ['fault','accounting','busy']){
  const f=fixture(t);
  freeze6(f);
  const db=new DatabaseSync(f.file);
  try{
   if(kind==='fault'){
    const exec=DatabaseSync.prototype.exec;
    t.mock.method(DatabaseSync.prototype,'exec',function(sql){
     if(sql==='PRAGMA user_version=7')throw Error('decision DDL fixture');
     return exec.call(this,sql);
    });
   }
   if(kind==='busy')db.exec('BEGIN IMMEDIATE');
   if(kind==='accounting')db.exec('UPDATE novelty_state SET rows=1');
   assert.throws(()=>f.open(),kind==='fault'?/decision DDL fixture/:kind==='busy'?e=>(e.errcode&255)===5:/accounting/);
   assert.equal(db.prepare('PRAGMA user_version').get().user_version,6);
   assert.equal(db.prepare('SELECT owner FROM state').get().owner,'legacy-owner');
   assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'novelty_decision%'").get().n,0);
   assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
   if(kind==='accounting')db.exec('UPDATE novelty_state SET rows=0');
  }finally{t.mock.restoreAll();if(db.isTransaction)db.exec('ROLLBACK');db.close();}
  const store=f.open();
  assert.equal(store.snapshot().schemaVersion,7);
  assert.deepEqual({...store.snapshot().decisions},{rows:0,bytes:0});
  assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
 }
});

test('real expiry blocks enrollment until counted restart, then only a fresh week qualifies',t=>{
 const f=fixture(t),s=f.s;
 for(let n=0;n<2016;n++)f.seal(START+W+n*W);
 f.set(START+W+2016*W+150000);
 s.observeBatch(f.packet(['expired.example']));
 assert.equal(s.snapshot().novelty.rows,1);
 f.set(f.at+86400000);
 assert.equal(s.prune().removedNovelty.expired,1);
 s.observeBatch(f.packet(['blocked.example']));
 assert.equal(s.snapshot().novelty.rows,0);
 assert.equal(s.snapshot().entries,2);
 const state=s.state(),expectedState={generation:state.generation,lastSequence:state.last_sequence};
 const token='c'.repeat(32),fromMs=f.at;
 s.beginRecovery({token,previewRevision:'b'.repeat(64),expectedState,fromMs,toMs:fromMs+1,
  reason:'security-first-seen-restart-info',expiredTickets:1});
 s.noteGap(fromMs,fromMs+1,{expectedState,auditToken:token});
 assert.equal(s.windowStreak(ns).state,'interrupted');
 assert.equal(s.snapshot().novelty.expired,0);
 assert.equal(s.get(ns,'expired.example').record.firstMs,fromMs-86400000);
 const start=Math.floor(f.at/W)*W+W;
 for(let n=0;n<2015;n++)f.seal(start+n*W);
 s.observeBatch(f.packet(['early.example']));
 assert.equal(s.snapshot().novelty.rows,0);
 f.seal(start+2015*W,1);
 f.set(start+2016*W+150000);
 s.observeBatch(f.packet(['ready.example','expired.example']));
 assert.deepEqual(s.noveltyQueue.page().items.map(ticket=>ticket.value),['ready.example']);
 assert.equal(s.recoveryAudit({before:null,limit:8}).items[0].expiredTickets,1);
});
