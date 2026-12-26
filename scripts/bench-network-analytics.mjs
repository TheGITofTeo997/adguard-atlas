import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { EventEmitter } from 'node:events';
import { AnalyticsStore } from '../server/analytics-store.js';
import { NetworkCapture } from '../server/network-history-capture.js';
import { createNetworkHistoryService } from '../server/network-history-service.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { readNetworkHistory } from '../server/network-history-reader.js';
import { registerNetworkHistoryRoutes } from '../server/network-history-routes.js';
const [mode,argument]=process.argv.slice(2),H=3600000,BASE=Date.UTC(2026,11,13,12);
if(process.argv.length>4||!['stream','range'].includes(mode)||mode==='range'&&!['shared','distinct','ranking','max-hour','references'].includes(argument)||
 mode==='stream'&&(!/^\d+$/.test(argument??'65')||Number(argument??65)<10||Number(argument??65)>120))throw Error('Use stream [10..120 seconds, default 65] | range shared|distinct|ranking|max-hour|references');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-analytics-bench-')),file=path.join(dir,'network-history.sqlite');
const wallStart=performance.now(),cpuStart=process.cpuUsage();let store,capture,service,peakRss=process.memoryUsage().rss;
const sample=()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);};
const pattern=(i,variant=0)=>canonicalNetworkQuery({instance:'fixture',client:'synthetic',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
 destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500+i%128,asnSource:'Fixture',organization:'Fixture',lat:variant,lng:0}]});
const groups=[{id:'fixture',name:'Fixture provider',asns:Array.from({length:128},(_,i)=>64500+i)}];
const percentile=(values,p)=>{const a=values.slice().sort((x,y)=>x-y);return a.length?a[Math.ceil(a.length*p)-1]:null;};
const result={scope:'local synthetic SQLite + worker, no DNS/GeoIP lookup, not Raspberry/ARM evidence',mode,scenario:argument??'65',runtime:process.version,platform:process.platform,arch:process.arch};
try{
 if(mode==='range'){
  let at=BASE;service=createNetworkHistoryService({file,instance:'fixture',enabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>at});
  const hours=['shared','references'].includes(argument)?168:argument==='distinct'?17:1,count=argument==='ranking'?129:argument==='max-hour'?2048:128;
  const writes=[];let seeded=0,writeError=null;
  for(let hour=0;hour<hours;hour++){
   at=BASE-(hours-hour)*H;
   const rows=argument==='references'?(hour===hours-1?1408:384):count;
   const entries=Array.from({length:rows},(_,i)=>({pattern:pattern(i,argument==='distinct'?hour/10:['max-hour','references'].includes(argument)?Math.floor(i/128)/10:0),count:1}));
   if(argument==='ranking')entries[128].pattern=canonicalNetworkQuery({instance:'fixture',client:'synthetic',domain:'fixture.example',recordType:'A',status:'NOERROR',filtered:false,
    destinations:[{ip:'1.1.1.1',provenance:'observed',asn:65000,asnSource:'Fixture',organization:'Fixture'}]});
   const start=performance.now(),value=await service.writeHour(at/H,entries);writes.push(performance.now()-start);sample();
   if(value.error){writeError=value.error;break;}seeded++;
  }
  at=BASE;const started=performance.now();
  const ranked=await service.rank({instance:'fixture',fromMs:BASE-hours*H,toMs:BASE,...(argument==='distinct'?{asn:64500}:{})},groups);sample();
  Object.assign(result,{virtualHours:hours,patternsPerHour:argument==='references'?{regular:384,last:1408}:count,seededHours:seeded,writeError,writeMedianMs:percentile(writes,.5),writeP95Ms:percentile(writes,.95),rankRoundTripMs:performance.now()-started,
   response:ranked.error?{error:ranked.error,outcome:ranked.outcome}:{state:ranked.result.state,matchedQueries:ranked.result.matchedQueries,asnRows:ranked.result.asns.length,
    providerHits:ranked.result.providers[0]?.hits??0,scannedPatterns:ranked.result.scannedPatterns,scannedReferences:ranked.result.scannedReferences}});
  if(argument==='shared'&&!writeError&&!ranked.error){assert.equal(ranked.result.providers[0].hits,21504);assert.equal(ranked.result.scannedPatterns,128);}
  if(argument==='distinct'&&!writeError){assert(ranked.error,'Unbounded distinct read must refuse');assert(!ranked.result);}
  if(argument==='ranking'&&!writeError){assert.equal(ranked.error,'network-history-ranking-budget');assert(!ranked.result);}
  if(argument==='references'&&!writeError){
   const entries=Array.from({length:1409},(_,i)=>({pattern:pattern(i,Math.floor(i/128)/10),count:1}));
   const overflow=await service.writeHour(BASE/H-1,entries);assert.equal(overflow.error,'network-history-reference-budget');
   result.nextReferenceError=overflow.error;
   const refused=await service.rank({instance:'fixture',fromMs:BASE-168*H,toMs:BASE},groups);
   assert.equal(refused.error,'network-history-pending-write');result.afterOverflow=refused.error;
  }
 }else{
  const seconds=Number(argument??65),start=performance.now(),now=()=>BASE+Math.floor(performance.now()-start);
  store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
  capture=new NetworkCapture({file,instance:'fixture',now,available:()=>true});store.networkHistory=capture;service=capture.service;
  const seed=await service.writeHour(BASE/H-1,Array.from({length:128},(_,i)=>({pattern:pattern(i),count:1})));assert(seed.result,JSON.stringify(seed));
  let handler;registerNetworkHistoryRoutes({get(){},post(_route,...handlers){handler=handlers.at(-1);}},{capture,instance:'fixture',now,canRead:()=>!store.pendingEvents,json:()=>{}});
  const reads=[],jobs=[],raw=[],enrich=[],drains=[];
  function read(){const started=performance.now(),res=new EventEmitter();res.set=()=>res;res.status=n=>{res.code=n;return res;};res.json=body=>{res.body=body;res.writableEnded=true;return res;};
   return handler({headers:{host:'atlas.fixture'},body:{window:'24h',groups}},res).then(()=>reads.push({status:res.code??200,ms:performance.now()-started,error:res.body.error??null,providerHits:res.body.providers?.[0]?.hits??null}));}
  const lookups=[{ip:'1.1.1.1',destination:{country:'France',countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'Fixture',organization:'Fixture',lat:0,lng:0}}];
  for(let second=0;second<seconds;second++){
   const delay=start+second*1000-performance.now();if(delay>0)await new Promise(r=>setTimeout(r,delay));
   if(second===0||second===61)jobs.push(read());
   const stamp=now(),entries=Array.from({length:25},(_,i)=>({timestamp:new Date(stamp+i),timestampRaw:new Date(stamp+i).toISOString(),client:'192.0.2.1',domain:'q-'+second+'-'+i+'.example',type:'A',status:'NOERROR',filtered:false,answer:['1.1.1.1']}));
   let at=performance.now();store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});raw.push(performance.now()-at);
   const batch=store.pending(25).map(row=>({id:row.id,lookups}));at=performance.now();store.completeBatch(batch);enrich.push(performance.now()-at);
   at=performance.now();capture.flushClosed();await capture.idle();drains.push(performance.now()-at);sample();
  }
  const remaining=start+seconds*1000-performance.now();if(remaining>0)await new Promise(r=>setTimeout(r,remaining));
  await Promise.all(jobs);await capture.close();const stats=capture.stats();sample();
  assert.equal(store.counts().events,seconds*25);assert.equal(store.pendingEvents,0);assert.equal(store.snapshot(now()).topCountryHits,seconds*25);
  const history=readNetworkHistory(file,{instance:'fixture',fromMs:BASE-H,toMs:BASE+H},{now:()=>BASE+H});
  assert.equal(history.matchedQueries,seconds*25+128);assert.equal(stats.dropped,0);assert.equal(stats.uncertain,0);
  Object.assign(result,{pacedSeconds:seconds,elapsedStreamMs:performance.now()-start,queries:seconds*25,rawP95Ms:percentile(raw,.95),enrichP95Ms:percentile(enrich,.95),drainP95Ms:percentile(drains,.95),reads,coverage:history.coverage,stats});
 }
 const cpu=process.cpuUsage(cpuStart);sample();
 result.peakSampledProcessRss=peakRss;result.cpuMs=(cpu.user+cpu.system)/1000;result.totalMs=performance.now()-wallStart;
 result.fileBytes=fs.readdirSync(dir).filter(name=>name.startsWith('network-history.sqlite')).map(name=>({name,bytes:fs.statSync(path.join(dir,name)).size}));
 console.log(JSON.stringify(result,null,2));
}finally{
 await capture?.close();await service?.close();store?.close();
 for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);
}
