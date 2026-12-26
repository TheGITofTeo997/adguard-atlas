import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { AnalyticsStore } from '../server/analytics-store.js';
import { NetworkCapture } from '../server/network-history-capture.js';
import { readNetworkHistory } from '../server/network-history-reader.js';
const enabled=process.argv[2]==='on',burst=process.argv[3]==='burst';
if(!['on','off'].includes(process.argv[2])||process.argv.length>4||process.argv[3]&&!burst)throw Error('Use on|off [burst]');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-capture-bench-')),file=path.join(dir,'network-history.sqlite'),BASE=Date.UTC(2026,11,13,12);
let now=BASE,capture,store;const rawTimes=[],enrichTimes=[];let peakRss=process.memoryUsage().rss;
const lookups=['1.1.1.1','8.8.8.8','9.9.9.9'].map((ip,i)=>({ip,destination:{country:i===2?'Japan':'France',countryCode:i===2?'JP':'FR',geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture',organization:'Network '+i}}));
const cpu=process.cpuUsage(),started=performance.now();
try{
 store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
 if(enabled){capture=new NetworkCapture({file,instance:'fixture',now:()=>now,available:()=>true});store.networkHistory=capture;}
 for(let second=0;second<60;second++){
  now=BASE+second*1000;const entries=Array.from({length:25},(_,i)=>({timestamp:new Date(now+i),timestampRaw:new Date(now+i).toISOString(),
   client:'192.0.2.1',domain:'q-'+second+'-'+i+'.example',type:'A',status:'NOERROR',filtered:false,answer:lookups.map(d=>d.ip)}));
  let at=performance.now();store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}});rawTimes.push(performance.now()-at);
  const batch=store.pending(25).map(row=>({id:row.id,lookups}));at=performance.now();store.completeBatch(batch);enrichTimes.push(performance.now()-at);
  if(enabled&&!burst)await capture.idle();peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 await capture?.idle();const stats=capture?.stats()??null;now=BASE+60000;await capture?.close();
 assert.equal(store.counts().events,1500);assert.equal(store.pendingEvents,0);assert.equal(store.snapshot(BASE+60000).topCountryHits,1500);
 let network=null;
 if(enabled){const data=readNetworkHistory(file,{instance:'fixture',fromMs:BASE,toMs:BASE+3600000,country:'FR',asn:64500},{now:()=>BASE+3600000});
  assert.equal(data.matchedQueries,stats.accepted);if(!burst)assert.equal(data.matchedQueries,1500);
  network={queries:data.matchedQueries,coverage:data.coverage,stats};
 }else assert(!fs.existsSync(file));
 const pct=(input,p)=>{const a=input.slice().sort((x,y)=>x-y);return a[Math.ceil(a.length*p)-1];};
 const used=process.cpuUsage(cpu);peakRss=Math.max(peakRss,process.memoryUsage().rss);
 console.log(JSON.stringify({scope:'synthetic M0 SQLite plus optional worker, virtual 60s/25qps, no real DNS or GeoIP',enabled,burst,runtime:process.version,platform:process.platform,arch:process.arch,
  rawRows:1500,rawMedianMs:pct(rawTimes,.5),rawP95Ms:pct(rawTimes,.95),enrichMedianMs:pct(enrichTimes,.5),enrichP95Ms:pct(enrichTimes,.95),
  peakSampledProcessRss:peakRss,cpuMs:(used.user+used.system)/1000,totalMs:performance.now()-started,network},null,2));
}finally{await capture?.close();store?.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
