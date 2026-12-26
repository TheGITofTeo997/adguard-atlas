import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {once} from 'node:events';
import {AnalyticsStore} from '../server/analytics-store.js';import {SecurityCapture} from '../server/security-core-capture.js';import {SecurityController} from '../server/security-core-controller.js';
const START=Date.UTC(2026,11,18,10),W=300000;
for(const phase of ['admit','record'])test('whole process kill after M0 commit before Security '+phase+' keeps ledger durable and restart coverage unknown',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-security-hook-')),file=path.join(dir,'analytics.sqlite'),securityFile=path.join(dir,'security-core.sqlite');
 let store,capture,timer,at=START+2000,output='',error='';
 const child=spawn(process.execPath,['scripts/security-postcommit-crash-worker.mjs',file,phase],{windowsHide:true}),exited=once(child,'exit');
 child.stderr.on('data',chunk=>{error+=chunk;});
 try{
  const ready=new Promise(resolve=>child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('READY '+phase))resolve();}));
  await Promise.race([ready,exited.then(()=>{throw Error('Crash child exited: '+error);}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Postcommit crash fixture timeout')),10000);})]);
  assert(!fs.existsSync(securityFile));child.kill('SIGKILL');await exited;
  store=new AnalyticsStore(file);assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(store.counts().events,1);assert.equal(store.pendingEvents,phase==='admit'?1:0);
  capture=new SecurityCapture({file:securityFile,instance:'fixture',enabled:true,mode:'continuous',available:()=>true,now:()=>at});store.securityCore=capture;
  const entry={timestamp:new Date(START+1000),timestampRaw:new Date(START+1000).toISOString(),client:'192.0.2.1',domain:'crash.fixture.example',type:'A',status:'NOERROR',filteringKnown:true,filtered:false,answer:['1.1.1.1']};
  assert.equal(store.commitPage('fixture',[entry],{newScan:true,scan:null,coverageWindow:{mode:'live'}}),0);
  if(phase==='admit')assert.deepEqual(store.completeBatch([{id:store.pending()[0].id,lookups:[]}]),[1]);
  assert.equal(store.pendingEvents,0);assert.equal(capture.pending.size,0);assert.equal(capture.queue.length,0);assert.equal(capture.stats().accepted,0);
  store.pending=()=>{throw Error('Security must never scan the raw ledger for recovery');};
  const collector={instance:'fixture',get continuousThrough(){return at;},liveWindowMs:15000},owner=new SecurityController({capture,collector,available:()=>true,now:()=>at});
  const attest=from=>capture.observeCoverage([{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from,to:from+W},lastSuccess:at,gaps:[]}]);
  at=START+W+120000;attest(START);assert.equal(capture.windowQuality(START,START+W,collector).coverage,'unknown');assert.equal((await owner.runOnce()).reason,'startup-window');assert(!fs.existsSync(securityFile));
  at=START+2*W+120000;attest(START+W);let result=await owner.runOnce();
  for(let i=0;result.state!=='consumed'&&i<8;i++){at+=1000;result=await owner.runOnce();}
  assert.equal(result.state,'consumed');assert.equal((await capture.service.readHot(START)).result,null);assert.equal((await capture.service.readHot(START+W)).result.checkpoint.rows[0].queries,0);
  assert.equal(store.counts().events,1);assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 }finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}await capture?.close();store?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
