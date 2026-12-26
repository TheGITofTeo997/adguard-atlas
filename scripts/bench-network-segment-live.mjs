import fs from 'node:fs';import crypto from 'node:crypto';import {performance} from 'node:perf_hooks';
import {DNSPoller} from '../server/dns-poller.js';import {createStore} from '../server/store.js';import {NetworkSegmentSettings} from '../server/network-segment-settings.js';
const settings=new NetworkSegmentSettings(createStore(null));settings.replace({version:1,segments:Array.from({length:64},(_,i)=>({id:'s'+i,name:'Fixture '+i,cidrs:[i+'.0.0.0/8',(i+64)+'.0.0.0/8',(0x2000+i).toString(16)+'::/16',(0x3000+i).toString(16)+'::/16']}))},0);
const start=performance.now(),cpuStart=process.cpuUsage(),results=[];let peakRss=process.memoryUsage().rss;
for(const enabled of [false,true]){
 let lookups=0,frames=0,bytes=0,classifications=0;const model={snapshot:()=>settings.snapshot(),classify(ip){classifications++;return settings.classify(ip);}};
 const p=new DNSPoller({}, {getSource:()=>({lat:0,lng:0}),lookup:async()=>{lookups++;return {lat:47,lng:8,countryCode:'FR',geoSource:'Fixture'};}},{liveFiltersEnabled:true,segmentSettings:enabled?model:null,geoConcurrency:2});
 p.broadcast=m=>{frames++;bytes+=Buffer.byteLength(JSON.stringify(m));};
 const entry={timestamp:new Date('2026-12-13T00:00:00Z'),client:'303f:1234:5678:9abc:def0:1234:5678:9abc',domain:'fixture.example',type:'A',answer:['1.1.1.1','8.8.8.8','9.9.9.9'],status:'NOERROR',filtered:false};
 for(let i=0;i<200;i++)await p.processDNSEntry(entry);lookups=0;frames=0;bytes=0;classifications=0;const samples=[];
 for(let sample=0;sample<5;sample++){const at=performance.now();for(let i=0;i<500;i++)await p.processDNSEntry(entry);samples.push(performance.now()-at);peakRss=Math.max(peakRss,process.memoryUsage().rss);}
 if(lookups!==7500||frames!==7500||classifications!==(enabled?2500:0))throw Error('Counter invariant');
 results.push({enabled,queriesPerSample:500,samplesMs:samples,lookups,frames,classifications,serializedBytes:bytes});
}
const inputs=Object.fromEntries(['server/dns-poller.js','server/network-segment-live.js','public/network-segment-live.js','server/network-segments.js','server/network-segment-settings.js','scripts/bench-network-segment-live.mjs'].map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));const cpu=process.cpuUsage(cpuStart);
const report={createdAt:new Date().toISOString(),scope:'Local synthetic preparation/publication microbenchmark: 64 segments/256 CIDRs, stub GeoIP, serialized frames; not collector/SQL/HTTP/WebSocket/browser/DNS/ARM or end-to-end resource validation',runtime:process.version,platform:process.platform,arch:process.arch,inputs,results,peakSampledProcessRss:peakRss,cpuMs:(cpu.user+cpu.system)/1000,totalMs:performance.now()-start};fs.writeFileSync('docs/benchmark-results/network-segment-live.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
