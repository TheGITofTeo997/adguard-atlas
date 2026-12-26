import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {AnalyticsStore} from '../server/analytics-store.js';import {SegmentCapture} from '../server/segment-history-capture.js';import {DNSPoller} from '../server/dns-poller.js';import {NetworkSegmentSettings} from '../server/network-segment-settings.js';
if(!['on','off'].includes(process.argv[2])||process.argv.length!==3)throw Error('Use on|off');
const enabled=process.argv[2]==='on',base=Date.UTC(2026,11,17,12,0,30),hour=Math.floor(base/3600000),dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segment-pipeline-bench-')),file=path.join(dir,'segment-history.sqlite');
const lookups=['1.1.1.1','8.8.8.8'].map((ip,i)=>({ip,destination:{country:i?'Japan':'France',countryCode:i?'JP':'FR',geoSource:'Fixture',asn:64500+i,asnSource:'ASN fixture'}}));
let now=base,store,capture,geoCalls=0,frames=0,peakRss=process.memoryUsage().rss;const rawTimes=[],enrichTimes=[],started=performance.now(),cpuStart=process.cpuUsage();let report;
try{
 store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
 if(enabled){capture=new SegmentCapture({file,instance:'fixture',enabled:true,segmentsEnabled:true,geographyEnabled:true,mode:'continuous',available:()=>true,now:()=>now});store.segmentHistory=capture;}
 const settings=new NetworkSegmentSettings({data:{networkSegments:{revision:1,config:{version:1,segments:[{id:'lan',name:'LAN',cidrs:['192.0.2.0/24']}]}}}});
 const geo={getSource:()=>({}),async lookup(ip){geoCalls++;return lookups.find(d=>d.ip===ip).destination;}};
 const poller=new DNSPoller({},geo,{inferDnsAnswers:false,liveFiltersEnabled:false,segmentSettings:settings},null,{instance:'fixture'},store);poller.broadcast=frame=>{assert(!Object.hasOwn(frame,'segmentAssignment'));frames++;};
 for(let offset=0;offset<1024;offset+=250){
  const length=Math.min(250,1024-offset);now=base+offset+length;
  const entries=Array.from({length},(_,i)=>({timestamp:new Date(base+offset+i),timestampRaw:new Date(base+offset+i).toISOString(),client:'192.0.2.1',domain:'domain'+((offset+i)%8)+'.example',type:'A',status:'NOERROR',filtered:false,answer:lookups.map(d=>d.ip)}));
  let at=performance.now();assert.equal(store.commitPage('fixture',entries,{newScan:true,scan:null,coverageWindow:{mode:'live'}}),length);rawTimes.push(performance.now()-at);
  while(store.pendingEvents){at=performance.now();await poller.drainEnrichment();enrichTimes.push(performance.now()-at);await capture?.idle();}
  peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 assert.equal(store.counts().events,1024);assert.equal(store.pendingEvents,0);assert.equal(geoCalls,2048);const homepage=store.snapshot(base+60000);assert.equal(homepage.topCountryHits,1024);
 let history=null;
 if(enabled){capture.tickRequested=true;capture.forceTick=true;await capture.drain();const read=await capture.service.readHours(hour,hour+1);assert(!read.error,read.error);assert.equal(read.result.hours.flatMap(h=>h.rows).reduce((n,r)=>n+r.count,0),1024);assert.equal(capture.stats().dropped,0);assert.equal(capture.stats().workerSkipped,0);history={queries:1024,patterns:read.result.hours[0].rows.length,readBytes:Buffer.byteLength(JSON.stringify(read.result)),statsBeforeClose:capture.stats()};}
 const closed=await capture?.close();assert(!closed?.error,closed?.error);if(enabled){history.databaseBytes=fs.statSync(file).size;history.finalStats=capture.stats();assert.equal(history.finalStats.worker.workerAlive,false);}else assert(!fs.existsSync(file));
 const percentile=(list,p)=>[...list].sort((a,b)=>a-b)[Math.ceil(list.length*p)-1],cpu=process.cpuUsage(cpuStart);
 const inputs=Object.fromEntries(['server/analytics-store.js','server/dns-poller.js','server/network-segment-live.js','server/network-segment-settings.js','server/network-history-capture.js','server/network-history-service.js','server/segment-history-capture.js','server/segment-history-store.js','server/segment-history-schema.js','server/segment-history-receipts.js','server/segment-history-accumulator.js','server/segment-history-service.js','server/segment-history-worker.js','server/storage-health.js','scripts/bench-segment-capture.mjs'].map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')]));
 report={createdAt:new Date().toISOString(),scope:'Single local synthetic 1024-row M0 commit/enrichment/poller run with two fixture lookups per query, eight patterns, one compiled CIDR, batches <=250 and worker drain between batches. No HTTP collector, external DNS/GeoIP, concurrent UI, full profile/ARM/RES or production load evidence.',enabled,runtime:process.version,platform:process.platform,arch:process.arch,inputs,rawRows:1024,geoCalls,frames,rawBatches:rawTimes.length,enrichmentBatches:enrichTimes.length,rawMedianMs:percentile(rawTimes,.5),rawP95Ms:percentile(rawTimes,.95),enrichMedianMs:percentile(enrichTimes,.5),enrichP95Ms:percentile(enrichTimes,.95),peakSampledProcessRss:Math.max(peakRss,process.memoryUsage().rss),cpuMs:(cpu.user+cpu.system)/1000,totalMs:performance.now()-started,homepage,history};
}finally{await capture?.close();store?.close();fs.rmSync(dir,{recursive:true});}
console.log(JSON.stringify(report,null,2));
