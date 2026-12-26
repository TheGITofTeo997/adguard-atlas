import { performance } from 'node:perf_hooks';
import { GeographyCohorts } from './geography-cohorts-prototype.mjs';
// Virtual-time, network-free feasibility measurement. No active collector or DB.
const [profile='balanced',workload='repeating',scope='full']=process.argv.slice(2);
if(process.argv.length>5||!['eco','balanced','performance'].includes(profile)||!['repeating','varied','week','mixed','networks'].includes(workload)||!['full','network'].includes(scope))throw Error('Use [eco|balanced|performance] [repeating|varied|week|mixed|networks] [full|network]');
const rate={eco:10,balanced:25,performance:100}[profile],seconds=workload==='week'?168*3600:3600,events=workload==='week'?168*128:rate*seconds;
const base=Date.UTC(2026,11,13,12),initial=process.memoryUsage();let now=base,peakRss=initial.rss,peakHeap=initial.heapUsed;
const cohorts=new GeographyCohorts({instance:'fixture',now:()=>now,scope});
const cpu=process.cpuUsage(),started=performance.now();
for(let i=0;i<events;i++){
 now=base+(workload==='week'?Math.floor(i/128)*3600000:Math.floor(i*1000/rate));
 const changingNetwork=['mixed','networks'].includes(workload),network=workload==='networks'?i:i%128;
 const query={instance:'fixture',client:'192.0.2.'+(1+i%8),domain:'name-'+(['varied','mixed','networks'].includes(workload)?i:i%128)+'.example',recordType:'A',status:'NOERROR',filtered:false,
  destinations:['1.1.1.1','8.8.8.8','9.9.9.9'].map((ip,n)=>({ip:changingNetwork?'8.'+(1+i%200)+'.'+Math.floor(i/200)%200+'.'+(n+1):ip,provenance:'observed',countryCode:n===2?'JP':'FR',geoSource:'Synthetic-MMDB',geoVersion:'fixture-v1',
   asn:64500+(changingNetwork?network*3:0)+n,organization:'Fixture network '+(changingNetwork?network+'-':'')+n,asnSource:'Synthetic-ASN',asnVersion:'fixture-v1',lat:n===2?35:47,lng:n===2?139:8}))};
 cohorts.admit([{id:i+1,mode:'live'}]);cohorts.record([{id:i+1,timestampMs:now,query}]);
 if(i%1000===0){const memory=process.memoryUsage();peakRss=Math.max(peakRss,memory.rss);peakHeap=Math.max(peakHeap,memory.heapUsed);}
}
const ingestMs=performance.now()-started,used=process.cpuUsage(cpu);
now=base+seconds*1000;const readStart=performance.now(),selected=cohorts.select({fromMs:base,toMs:now,country:'FR',asn:64500}),readMs=performance.now()-readStart;
const shouldRefuse=workload==='networks'||scope==='full'&&['varied','mixed'].includes(workload);
const expectedMatched=workload==='mixed'?Math.ceil(events/128):events;
if(shouldRefuse?selected.error!=='cohort-incomplete':selected.error||selected.matchedQueries!==expectedMatched)throw Error('Cohort benchmark correctness mismatch');
const final=process.memoryUsage();
console.log(JSON.stringify({profile,workload,projectionScope:scope,virtualSeconds:seconds,queries:events,references:cohorts.references,patterns:cohorts.patterns,serializedPatternBytes:cohorts.bytes,
 skipped:cohorts.skipped,readError:selected.error??null,matchedQueries:selected.matchedQueries??null,ingestMs,readMs,cpuMs:(used.user+used.system)/1000,
 initialRss:initial.rss,peakSampledRss:Math.max(peakRss,final.rss),peakSampledHeap:Math.max(peakHeap,final.heapUsed),runtime:process.version,platform:process.platform,arch:process.arch},null,2));
