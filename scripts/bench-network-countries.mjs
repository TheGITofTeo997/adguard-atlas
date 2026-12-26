import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNetworkHistoryService } from '../server/network-history-service.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
const H=3600000,BASE=Date.UTC(2026,11,13,12),dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-countries-bench-')),file=path.join(dir,'network-history.sqlite');
let now=BASE-168*H,peakRss=process.memoryUsage().rss,seeded=0,writeError=null;
const started=performance.now(),cpu=process.cpuUsage(),service=createNetworkHistoryService({file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>now});
try{
 const entries=Array.from({length:128},(_,i)=>({count:1,pattern:canonicalNetworkQuery({instance:'fixture',client:'synthetic',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
  destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:i%2?'JP':'FR',geoSource:i%8?'Fixture':null,geoVersion:'v1',asn:64500+i,asnSource:'Fixture'}]})}));
 for(let hour=0;hour<168;hour++){
  now=BASE-(168-hour)*H;const value=await service.writeHour(now/H,entries);peakRss=Math.max(peakRss,process.memoryUsage().rss);
  if(value.error){writeError=value.error;break;}seeded++;
 }
 now=BASE;const results=[];
 for(const [window,hours]of [['24h',24],['7d',168]]){
  const before=performance.now(),value=await service.countries({instance:'fixture',fromMs:BASE-hours*H,toMs:BASE});peakRss=Math.max(peakRss,process.memoryUsage().rss);
  if(!writeError&&!value.error){assert.equal(value.result.current.eligibleQueries,hours*128);assert.equal(value.result.current.distinctCountries,2);assert.equal(value.result.current.unknownRate,.125);
   if(window==='24h'){assert.equal(value.result.previous.eligibleQueries,3072);assert(value.result.rows.every(row=>row.deltaHits===0));}
   else{assert.equal(value.result.previous,null);assert.equal(value.result.previousUnavailableReason,'outside-network-retention');}}
  results.push({window,roundTripMs:performance.now()-before,...(value.error?{error:value.error}:{scannedPatterns:value.result.scannedPatterns,scannedReferences:value.result.scannedReferences,
   eligibleQueries:value.result.current.eligibleQueries,countryHits:value.result.current.countryHits,distinctCountries:value.result.current.distinctCountries,unknownRate:value.result.current.unknownRate,previousUnavailableReason:value.result.previousUnavailableReason,responseBytes:Buffer.byteLength(JSON.stringify(value.result))})});
 }
 const usage=process.cpuUsage(cpu),inputs=['server/network-history-countries.js','server/network-history-reader.js','server/network-history-worker.js','server/network-history-service.js','server/network-history-store.js','scripts/bench-network-countries.mjs'];
 const report={createdAt:new Date().toISOString(),scope:'Single local synthetic worker/SQLite run, virtual 168h; no HTTP/auth, M0 ingestion, DNS, MMDB, browser or ARM benchmark',runtime:process.version,platform:process.platform,arch:process.arch,
  inputs:Object.fromEntries(inputs.map(name=>[name,createHash('sha256').update(fs.readFileSync(name)).digest('hex')])),seededHours:seeded,writeError,results,peakSampledProcessRss:peakRss,cpuMs:(usage.user+usage.system)/1000,totalMs:performance.now()-started,databaseBytes:fs.statSync(file).size};
 fs.mkdirSync('docs/benchmark-results',{recursive:true});fs.writeFileSync('docs/benchmark-results/network-countries.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await service.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
