import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {performance} from 'node:perf_hooks';import {DatabaseSync} from 'node:sqlite';
import {SecurityCoreStore} from '../server/security-core-store.js';
import {SecurityCapture} from '../server/security-core-capture.js';
import {SecurityController} from '../server/security-core-controller.js';
import {normalizeVolumeRule,securityVolumeContext,validateSecurityVolumeBaseline} from '../server/security-volume.js';

// Synthetic fixture only: baseline records are seeded, not learned by a real collector.
// No runtime flags, raw-ledger reads, resolver, external services or timer added to Atlas.
assert.equal(process.argv.length,2,'This fixture accepts no input paths or options');
const START=Date.UTC(2026,11,7,9),W=300000,DAY=86400000,rule=normalizeVolumeRule(),ruleText=JSON.stringify(rule);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-security-controller-bench-')),file=path.join(dir,'security-core.sqlite');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
let at=START-1,available=true,capture,controller,report,error,peak=process.memoryUsage().rss;
const started=performance.now(),cpu=process.cpuUsage(),lag=[];let due=performance.now()+10;
const monitor=setInterval(()=>{const n=performance.now();lag.push(Math.max(0,n-due));due=n+10;peak=Math.max(peak,process.memoryUsage().rss);},10);
try{
 const scopes=[{kind:'instance',id:'fixture'},...Array.from({length:128},(_,i)=>({kind:'client',id:'10.0.0.'+i})),...Array.from({length:64},(_,i)=>({kind:'segment',id:'s'+i,revision:1}))];
 const seed=new SecurityCoreStore(file,'fixture',{now:()=>at});
 try{seed.transaction(()=>{for(const scope of scopes){
  const bucket={instance:'fixture',scope,fromMs:START,toMs:START+W,queries:1000,blocked:0,nxdomain:0,coverage:'observed',collector:'ready',acquisition:'live',closed:true},context=securityVolumeContext(bucket,rule);
  const base={version:1,context,ruleKey:ruleText,firstMs:START-14*DAY,lastMs:START-3*DAY+W,samples:36,days:[14,7,3].map(d=>Math.floor((START-d*DAY)/DAY)),mean:1,deviation:0,lastQueries:1};
  validateSecurityVolumeBaseline(base,bucket,rule);seed.putValue('baselines',sha(context+'\n'+ruleText),base);
 }});seed.close({clean:true});}finally{seed.close();}
 capture=new SecurityCapture({file,instance:'fixture',enabled:true,mode:'continuous',available:()=>available,now:()=>at});
 // Only the source state/metadata are synthetic here; the capture/quality/controller/worker/stores are real.
 const collector={instance:'fixture',get continuousThrough(){return at;},liveWindowMs:15000,inFlight:false,pages:[],bufferedEvents:0,ownScanStarted:null};
 controller=new SecurityController({capture,collector,available:()=>available,now:()=>at});
 const startup=performance.now();assert((await capture.service.start()).result.ready);const startupMs=performance.now()-startup;
 let ingestMs=0,flushMs=0;const checkpoints=[];
 for(let bucket=0;bucket<2;bucket++){
  at=START+bucket*W+1000;const began=performance.now();
  for(let offset=0;offset<30000;offset+=32){
   const rows=Array.from({length:Math.min(32,30000-offset)},(_,j)=>{const n=offset+j;return {id:bucket*30000+n+1,timestamp:at,filteringKnown:true,query:{client:'10.0.0.'+n%128,domain:'d'+n+'.example',recordType:'A',status:'NOERROR',filtered:false},segmentAssignment:{version:1,revision:1,scope:'prepared-observed-source',segmentId:'s'+n%64,status:'assigned',reason:'configured-cidr',name:'Synthetic',color:'#123456'}};});
   capture.admit(rows.map(row=>({id:row.id,timestamp:row.timestamp,mode:'live'})));capture.record(rows);await capture.idle();
   assert.equal(capture.stats().failedSinceStart,false,JSON.stringify(capture.stats()));
  }
  ingestMs+=performance.now()-began;const flush=performance.now();capture.flushRequested=true;capture.forceFlush=true;await capture.drain();flushMs+=performance.now()-flush;
  const hot=(await capture.service.readHot(START+bucket*W)).result;assert.equal(hot.checkpoint.rows.length,193);checkpoints.push(Buffer.byteLength(JSON.stringify(hot.checkpoint)));
 }
 assert.equal(capture.stats().accepted,60000);assert.equal(capture.stats().dropped,0);
 at=START+2*W+120000;
 for(let b=0;b<2;b++)capture.observeCoverage([{coverage:'cursor-window',coverageWindow:{mode:'live',status:'bounded',from:START+b*W,to:START+(b+1)*W},lastSuccess:at,gaps:[]}]);
 assert.equal(capture.windowQuality(START,START+W,collector).coverage,'observed');
 const beforePressure=capture.service.stats();available=false;const pressureStates=[];
 for(let i=0;i<3;i++){at+=1000;pressureStates.push(await controller.runOnce());}
 assert(pressureStates.every(r=>r.reason==='resource-pressure'));
 assert.deepEqual(capture.service.stats(),beforePressure,'resource gate must not send worker jobs');available=true;
 const scheduling=performance.now(),steps=[];let consumed=0;
 for(let attempt=0;attempt<256&&consumed<2;attempt++){
  at+=1000;const tick=performance.now(),result=await controller.runOnce();
  steps.push({state:result.state,reason:result.reason??null,processed:result.processed??0,elapsedMs:performance.now()-tick});
  if(result.state==='consumed')consumed++;
  assert(['pending','consumed','delayed'].includes(result.state),JSON.stringify(result));
  if(consumed<2)await new Promise(r=>setTimeout(r,25));
 }
 const schedulingMs=performance.now()-scheduling,live=new DatabaseSync(file),alerts=new DatabaseSync(path.join(dir,'security-alerts.sqlite'));
 let evaluated,alertCount,receipts,baselineSamples,states;
 try{
  evaluated=live.prepare('SELECT count(*) n FROM evaluations').get().n;alertCount=alerts.prepare('SELECT alerts_count n FROM state').get().n;receipts=alerts.prepare('SELECT receipts_count n FROM state').get().n;
  baselineSamples=live.prepare('SELECT payload FROM baselines LIMIT 193').all().map(row=>JSON.parse(row.payload).samples);
  states=live.prepare('SELECT payload FROM evaluations LIMIT 386').all().reduce((out,row)=>{const value=JSON.parse(row.payload).assessment.state;out[value]=(out[value]??0)+1;return out;},{});
  assert.equal(live.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(alerts.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 }finally{live.close();alerts.close();}
 const usage=process.cpuUsage(cpu),files=['scripts/bench-security-controller.mjs','server/security-core-controller.js','server/security-core-capture.js','server/security-core-quality.js','server/security-core-worker.js','server/security-core-service.js','server/security-core-store.js','server/security-core-scheduler.js','server/security-core-accumulator.js','server/security-core-gap.js','server/security-alert-store.js','server/security-alert-provider.js','server/security-alert-lifecycle.js','server/security-alert-data.js','server/security-volume.js','server/security-aggregation.js','server/network-history-capture.js','server/network-history-service.js','server/network-history-protocol.js'];
 report={createdAt:new Date().toISOString(),node:process.version,platform:process.platform,arch:process.arch,scope:'Single local synthetic capture/quality/controller/worker/provider run:60000 new facts,two windows,128 IPs/64 segments,193 scopes;193 validated baselines seeded offline at mean1/samples36/three weekdays,not a real training or collector run.Three resource-predicate deferrals,no concurrent source or SQLite reader held.25ms pacing,synthetic wall clock advances1s/tick,max256ticks. No DNS,UI,HTTP,M0 concurrency,ARM,SDcard,coldcache,soak or production claim. RSS sampled whole process;CPU process+worker;event-loop delays include harness/generation/GC,not DNS latency.',startupMs,ingestMs,flushMs,schedulingMs,consumedBuckets:consumed,evaluated,alertCount,receipts,states,baselineSamplesUnchanged:baselineSamples.length===193&&baselineSamples.every(n=>n===36),pressureStates,steps,checkpointBytes:checkpoints,captureStats:capture.stats(),controllerStats:controller.stats(),databaseBytes:fs.statSync(file).size,alertDatabaseBytes:fs.statSync(path.join(dir,'security-alerts.sqlite')).size,maxSampledRss:peak,cpuMs:(usage.user+usage.system)/1000,totalMs:performance.now()-started,eventLoopSamples:lag.length,maxEventLoopDelayMs:Math.max(0,...lag),hashes:Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(f))]))};
 assert.equal(consumed,2,'Bounded controller harness exhausted');assert.equal(evaluated,386);assert.equal(alertCount,193);assert.equal(receipts,193);assert.deepEqual(states,{watch:193,anomalous:193});assert(report.baselineSamplesUnchanged);
}catch(e){error=e;report??={createdAt:new Date().toISOString(),failed:true,error:String(e),captureStats:capture?.stats(),controllerStats:controller?.stats()};}
finally{clearInterval(monitor);await capture?.close();fs.rmSync(dir,{recursive:true,force:true});}
fs.mkdirSync('benchmark-results',{recursive:true});fs.writeFileSync('benchmark-results/security-controller.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({consumedBuckets:report.consumedBuckets,alertCount:report.alertCount,steps:report.steps?.length,schedulingMs:report.schedulingMs,maxStepMs:Math.max(0,...(report.steps??[]).map(r=>r.elapsedMs)),cpuMs:report.cpuMs,maxSampledRss:report.maxSampledRss,error:report.error}));
if(error)throw error;
