import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { NetworkHistoryStore, NETWORK_HOUR as H } from '../server/network-history-store.js';
import { readNetworkHistory } from '../server/network-history-reader.js';
// SQLite fixture, virtual hours and weighted snapshots, not a sustained collector.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-bench-')),file=path.join(dir,'network-history.sqlite');
const base=Date.UTC(2026,11,13,12);let now=base,store,peakActive=0,peakRss=process.memoryUsage().rss;
const pattern=i=>canonicalNetworkQuery({instance:'fixture',client:'fixture',domain:'benchmark-'+i+'.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture',organization:'Network '+i},
  {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',asn:99999,asnSource:'ASN fixture',organization:'Japan network'}]});
const records=Array.from({length:128},(_,i)=>({pattern:pattern(i),count:10}));
const durations=[],reads=[],cpu=process.cpuUsage(),started=performance.now();let error=null;
try{
 store=new NetworkHistoryStore(file,{instance:'fixture',now:()=>now});
 const active=store.activeBytes.bind(store);store.activeBytes=()=>{const value=active();peakActive=Math.max(peakActive,value);return value;};
 for(let i=0;i<168;i++){
  now=base+(i+1)*H;const at=performance.now();
  try{store.writeHour(base/H+i,records);durations.push(performance.now()-at);}
  catch(failure){error=failure.code??failure.message;break;}
  peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 if(!error){
  assert.equal(store.db.prepare('SELECT sum(hits) n FROM hour_counts').get().n,215040);
  for(const hours of [24,168]){
   const at=performance.now();let value,failure=null;
   try{value=readNetworkHistory(file,{instance:'fixture',fromMs:now-hours*H,toMs:now,country:'FR',asn:64500},{now:()=>now});assert.equal(value.matchedQueries,hours*10);}
   catch(err){failure=err.code??err.message;}
   reads.push({hours,elapsedMs:performance.now()-at,error:failure,matchedQueries:value?.matchedQueries??null,patterns:value?.scannedPatterns??null,references:value?.scannedReferences??null});
  }
 }
 const beforeStress=store.db.prepare('SELECT sum(hits) n FROM hour_counts').get().n;
 const stress=Array.from({length:2048},(_,i)=>({pattern:pattern(1000+i),count:1})),at=performance.now();let stressError=null;
 try{store.writeHour(Math.floor(now/H)-1,stress);}catch(err){stressError=err.code??err.message;}
 if(stressError)assert.equal(store.db.prepare('SELECT sum(hits) n FROM hour_counts').get().n,beforeStress);
 assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 const stressMs=performance.now()-at,cpuUsed=process.cpuUsage(cpu);
 peakRss=Math.max(peakRss,process.memoryUsage().rss);
 const sorted=durations.slice().sort((a,b)=>a-b),percent=p=>sorted[Math.max(0,Math.ceil(sorted.length*p)-1)]??null;
 console.log(JSON.stringify({scope:'isolated SQLite snapshot store, virtual time, no collector/DNS/HTTP, weighted counts',runtime:process.version,platform:process.platform,arch:process.arch,
  virtualHours:168,completedSnapshots:durations.length,expectedRepresentedQueries:215040,initialError:error,
  writeMedianMs:percent(.5),writeP95Ms:percent(.95),writeMaxMs:sorted.at(-1)??null,reads,
  stress:{patterns:2048,elapsedMs:stressMs,error:stressError},databaseBytes:fs.statSync(file).size,
  peakSampledActiveBytes:peakActive,peakSampledRss:peakRss,cpuMs:(cpuUsed.user+cpuUsed.system)/1000,totalMs:performance.now()-started},null,2));
}finally{store?.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
