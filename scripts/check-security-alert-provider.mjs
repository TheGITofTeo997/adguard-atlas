import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';import {once} from 'node:events';
import {SecurityCoreStore} from '../server/security-core-store.js';import {SecurityAggregationBucket} from '../server/security-aggregation.js';import {SecurityCoreScheduler} from '../server/security-core-scheduler.js';
import {SecurityAlertStore} from '../server/security-alert-store.js';import {createSecurityAlertProviders} from '../server/security-alert-provider.js';import {volumeAlertKey} from '../server/security-alert-lifecycle.js';
const START=Date.UTC(2026,11,7,9),W=300000,DAY=86400000,SCOPE={kind:'client',id:'192.0.2.1'},QUALITY={coverage:'observed',collector:'ready'};
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-alert-provider-'));let at=START+1000,next=1;
 const core=new SecurityCoreStore(path.join(dir,'security-core.sqlite'),'fixture',{now:()=>at}),file=path.join(dir,'security-alerts.sqlite');let alerts=new SecurityAlertStore(file,'fixture',{now:()=>at});core.reserveTickets();
 t.after(()=>{core.close();alerts.close();fs.rmSync(dir,{recursive:true,force:true});});
 const f={core,file,dir,get at(){return at;},get alerts(){return alerts;},providers:()=>createSecurityAlertProviders(core,alerts),
  reopenAlerts(){alerts.close();alerts=new SecurityAlertStore(file,'fixture',{now:()=>at});},
  save(from,n){at=Math.max(at,from+1000);core.prune();const b=new SecurityAggregationBucket({instance:'fixture',fromMs:from});for(let i=0;i<n;i+=32)b.record(Array.from({length:Math.min(32,n-i)},()=>({id:next++,timestampMs:from+1000,mode:'live',client:SCOPE.id,assignment:null,domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false})));core.begin(from,1);core.writeHot(1,b.checkpoint());at=from+W+120000;},
  job(extra={}){return new SecurityCoreScheduler(core,{now:()=>at,clock:()=>0,qualityForBucket:()=>QUALITY,...f.providers(),...extra});},
  mature(){for(let d=0;d<10;d++){if([0,6].includes(new Date(START+d*DAY).getUTCDay()))continue;for(let i=0;i<4;i++){f.save(START+d*DAY+i*W,100);assert.equal(f.job().step().state,'consumed');}}const from=START+10*DAY;f.save(from,400);assert.equal(f.job().step().state,'consumed');f.save(from+W,400);return from+W;}
 };return f;
}
test('real scheduler uses persistent scoped lookup, consumes learning and never fabricates alerts or raw reads',t=>{
 const f=fixture(t),p=f.providers();assert.equal(p.unresolvedForScope(SCOPE,START,{}),false);f.save(START,100);assert.equal(f.job().step().state,'consumed');assert.equal(f.alerts.state().alerts_count,0);assert.equal(f.core.db.isTransaction,false);assert.equal(f.alerts.db.isTransaction,false);
 const saved=f.core.readEvaluation(START,SCOPE);assert.equal(saved.assessment.state,'learning');const read=f.core.readHot;f.core.readHot=()=>{throw Error('unexpected checkpoint read');};assert.equal(p.onEvaluation({fromMs:START,scope:SCOPE,epoch:1,result:saved}),true);f.core.readHot=read;
 assert.throws(()=>p.onEvaluation({fromMs:START,scope:SCOPE,epoch:1,result:{...saved,assessment:{...saved.assessment,observed:101}}}),/uncommitted-evaluation/);
 assert.throws(()=>p.onEvaluation({fromMs:START+W,scope:SCOPE,epoch:1,result:saved}),/uncommitted-evaluation/);
});
for(const mode of ['before-commit','after-commit'])test('forced AlertStore process termination '+mode+' keeps Core replayable without duplicated alerts',async t=>{
 const f=fixture(t),from=f.mature();f.core.finalize(from,QUALITY);const snapshot=f.core.readHot(from);
 const batch=f.core.evaluateBatch(from,snapshot.checkpoint.rows.map(row=>({scope:row.scope,unresolved:false})),{clock:()=>0});assert.equal(batch.complete,true);
 const input=path.join(f.dir,'assessment.json'),marker=path.join(f.dir,'boundary');fs.writeFileSync(input,JSON.stringify(batch.results[0].assessment));f.alerts.close();
 const source=`import fs from 'node:fs';import {SecurityAlertStore} from ${JSON.stringify(new URL('../server/security-alert-store.js',import.meta.url).href)};const [file,input,marker,mode,now]=process.argv.slice(1);const s=new SecurityAlertStore(file,'fixture',{now:()=>Number(now)});const stop=()=>{fs.writeFileSync(marker,'ready');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000);};if(mode==='before-commit'){const audit=s.audit.bind(s);s.audit=event=>{audit(event);stop();};}s.deliver(JSON.parse(fs.readFileSync(input,'utf8')),1);if(mode==='after-commit')stop();`;
 const child=spawn(process.execPath,['--input-type=module','-e',source,f.file,input,marker,mode,String(f.at)],{stdio:['ignore','pipe','pipe']});let error='';child.stderr.on('data',d=>error+=d);t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');});
 const deadline=Date.now()+5000;while(!fs.existsSync(marker)&&child.exitCode===null&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));assert(fs.existsSync(marker),error);const exit=once(child,'exit');child.kill('SIGKILL');await exit;
 f.reopenAlerts();assert.equal(f.alerts.state().alerts_count,mode==='after-commit'?1:0);assert.equal(f.alerts.state().receipts_count,mode==='after-commit'?1:0);assert.equal(f.alerts.state().audit_count,mode==='after-commit'?1:0);
 assert.equal(f.core.readHot(from).consumed,0);assert.equal(f.job().step().state,'consumed');assert.equal(f.alerts.state().alerts_count,2);assert.equal(f.alerts.state().audit_count,2);assert.equal(f.alerts.get(volumeAlertKey('fixture',SCOPE)).count,1);assert.equal(f.alerts.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(f.alerts.db.isTransaction,false);
});
test('durable alert commit followed by lost acknowledgement replays without count or audit duplication',t=>{
 const f=fixture(t),from=f.mature(),p=f.providers();let lost=false;
 assert.throws(()=>f.job({onEvaluation:value=>{p.onEvaluation(value);lost=true;throw Error('fixture lost ACK');}}).step(),/lost ACK/);assert(lost);assert.equal(f.core.readHot(from).consumed,0);assert.equal(f.alerts.state().alerts_count,1);
 const audit=f.alerts.state().audit_count;f.reopenAlerts();assert.equal(f.job().step().state,'consumed');assert.equal(f.alerts.state().alerts_count,2);assert.equal(f.alerts.state().audit_count,audit+1);
 const key=volumeAlertKey('fixture',SCOPE);assert.equal(f.alerts.get(key).count,1);assert(f.providers().unresolvedForScope(SCOPE,from,{}));
 assert.equal(f.providers().unresolvedForScope(SCOPE,from,{factor:4}),false);
 f.save(from+W,400);assert.equal(f.job().step().state,'consumed');assert.equal(f.core.readEvaluation(from+W,SCOPE).assessment.reason,'unresolved-anomaly-no-training');assert.equal(f.alerts.get(key).count,1);
});
test('SQLite BUSY in AlertStore leaves Core evaluated but unconsumed and replayable after release',t=>{
 const f=fixture(t),from=f.mature(),lock=new DatabaseSync(f.file);try{lock.exec('BEGIN IMMEDIATE');assert.throws(()=>f.job().step(),e=>(e.errcode&255)===5);assert.equal(f.core.readHot(from).consumed,0);assert.equal(f.alerts.state().alerts_count,0);assert.equal(f.core.db.isTransaction,false);assert.equal(f.alerts.db.isTransaction,false);}finally{lock.exec('ROLLBACK');lock.close();}
 assert.equal(f.job().step().state,'consumed');assert.equal(f.alerts.state().alerts_count,2);
});
test('late Core loss synchronizes epoch before unresolved lookup and does not resolve old incidents',t=>{
 const f=fixture(t),from=f.mature();assert.equal(f.job().step().state,'consumed');const key=volumeAlertKey('fixture',SCOPE);assert(f.providers().unresolvedForScope(SCOPE,from,{}));f.core.noteLoss(from,from+W);assert.equal(f.core.state().epoch,2);assert.equal(f.alerts.state().epoch,1);
 assert.equal(f.providers().unresolvedForScope(SCOPE,from,{}),false);assert.equal(f.alerts.state().epoch,2);assert.equal(f.alerts.get(key).status,'open');assert.equal(f.alerts.get(key).evidenceState,'invalidated');f.reopenAlerts();assert.equal(f.alerts.state().epoch,2);
 assert.throws(()=>f.providers().onEvaluation({fromMs:from,scope:SCOPE,epoch:1,result:{}}),/epoch-changed/);
});
test('failed epoch synchronization and ahead-of-Core epoch fail closed instead of returning unresolved false',t=>{
 const f=fixture(t);f.save(START,100);f.job().step();f.core.noteLoss(START,START+W);f.alerts.storageHealth={assertWritable(){throw Error('fixture pressure');}};
 assert.throws(()=>f.providers().unresolvedForScope(SCOPE,START,{}),/fixture pressure/);assert.equal(f.alerts.state().epoch,1);f.alerts.storageHealth=null;assert.equal(f.providers().unresolvedForScope(SCOPE,START,{}),false);f.alerts.advanceEpoch(3);assert.throws(()=>f.providers().unresolvedForScope(SCOPE,START,{}),/epoch-ahead/);
});
test('bounded evaluation read rejects corrupt payload, wrong epoch and stale owner without an open snapshot',t=>{
 const f=fixture(t);f.save(START,100);f.job().step();assert.throws(()=>f.core.readEvaluation(START,SCOPE,{epoch:2}),/evaluation-context/);f.core.db.exec("UPDATE evaluations SET hash='corrupt'");assert.throws(()=>f.core.readEvaluation(START,SCOPE),/corrupt-value/);assert.equal(f.core.db.isTransaction,false);f.alerts.db.exec("UPDATE state SET owner='other'");assert.throws(()=>f.providers().unresolvedForScope(SCOPE,START,{}),/stale-writer/);
 assert.throws(()=>createSecurityAlertProviders(f.core,{instance:'other'}),/provider-instance/);
});
