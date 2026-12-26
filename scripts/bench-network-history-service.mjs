import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { createNetworkHistoryService } from '../server/network-history-service.js';
const H=3600000,BASE=Date.UTC(2026,11,13,12);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-service-bench-')),file=path.join(dir,'network-history.sqlite');
let now=BASE,service,timer;
const initialRss=process.memoryUsage().rss;let peakRss=initialRss,last=performance.now();const delays=[],submits=[],durations=[];
const pattern=i=>canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'benchmark-'+i+'.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500+i,asnSource:'Fixture',organization:'Network '+i}]});
const open=()=>createNetworkHistoryService({file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>now});
const cpu=process.cpuUsage(),started=performance.now();
try{
 service=open();const at=performance.now();assert((await service.start()).result);const startupMs=performance.now()-at;
 const rows=Array.from({length:128},(_,i)=>({pattern:pattern(i),count:10}));
 timer=setInterval(()=>{const t=performance.now();delays.push(t-last);last=t;peakRss=Math.max(peakRss,process.memoryUsage().rss);},5);last=performance.now();
 for(let i=0;i<24;i++){
  now=BASE+(i+1)*H;const begin=performance.now(),pending=service.writeHour(BASE/H+i,rows);submits.push(performance.now()-begin);
  const value=await pending;assert.equal(value.result?.queries,1280,JSON.stringify(value));durations.push(performance.now()-begin);
 }
 let begin=performance.now();const read=await service.read({instance:'fixture',fromMs:BASE,toMs:now,country:'FR',asn:64500});
 assert.equal(read.result?.matchedQueries,240,JSON.stringify(read));const readMs=performance.now()-begin;
 const stressRows=Array.from({length:2048},(_,i)=>({pattern:pattern(1000+i),count:1}));
 begin=performance.now();const stressPending=service.writeHour(BASE/H+23,stressRows),stressSubmitMs=performance.now()-begin;
 const stress=await stressPending,stressMs=performance.now()-begin;
 const beforeClose=service.stats();await service.close({clean:true});const afterClose=service.stats();assert.equal(afterClose.workerAlive,false);
 clearInterval(timer);timer=null;
 // Explicit recovery opens a replacement only after shutdown, never replays automatically.
 let recovered=null;
 if(stress.error){service=open();const value=await service.read({instance:'fixture',fromMs:BASE,toMs:now,country:'FR',asn:64500});assert.equal(value.result?.matchedQueries,240,JSON.stringify(value));recovered={matchedQueries:value.result.matchedQueries,coverage:value.result.coverage};await service.close({clean:true});}
 peakRss=Math.max(peakRss,process.memoryUsage().rss);
 const percentile=(values,p)=>{const a=values.slice().sort((x,y)=>x-y);return a[Math.max(0,Math.ceil(a.length*p)-1)]??null;};
 const used=process.cpuUsage(cpu);
 console.log(JSON.stringify({scope:'one process plus one worker, synthetic weighted hourly snapshots, not sustained M0/DNS',runtime:process.version,platform:process.platform,arch:process.arch,
  startupMs,virtualHours:24,snapshots:24,representedQueries:30720,submitMedianMs:percentile(submits,.5),submitP95Ms:percentile(submits,.95),
  writeMedianMs:percentile(durations,.5),writeP95Ms:percentile(durations,.95),readMs,matchedQueries:read.result.matchedQueries,
  pulseIntervalMs:5,pulseSamples:delays.length,pulseP95Ms:percentile(delays,.95),pulseMaxMs:Math.max(...delays),
  stress:{error:stress.error??null,outcome:stress.outcome??'acknowledged',submitMs:stressSubmitMs,totalMs:stressMs},recovered,
  initialRss,peakSampledProcessRss:peakRss,beforeClose,afterClose,cpuMs:(used.user+used.system)/1000,totalMs:performance.now()-started},null,2));
}finally{clearInterval(timer);await service?.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
