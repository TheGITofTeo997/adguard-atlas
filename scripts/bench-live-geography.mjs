import { performance } from 'node:perf_hooks';
import { LiveGeographyQueries } from '../public/live-geography-queries.js';

// Synthetic virtual time. Measures CPU work, not wall-clock throughput or DNS latency.
const names=['eco','balanced','performance'];
const args=process.argv.slice(2);
if(args.length>1 || (args.length && !names.includes(args[0])))throw Error('Use an optional eco, balanced or performance profile');
for(const profile of args.length?args:names){
 const rate={eco:10,balanced:25,performance:100}[profile];
 const base=Date.UTC(2026,11,13,12);let now=base;
 const live=new LiveGeographyQueries({now:()=>now});
 const times=[];let lastSecond=-1,created=0,snapshot;
 const cpu=process.cpuUsage(),started=performance.now();
 for(let n=0;n<rate*60;n++){
   now=base+Math.floor(n*1000/rate);
   for(let index=0;index<3;index++){
     const reply=live.accept({type:'dns_query',queryId:'fixture:'+n,queryBatch:{index,size:3,instance:profile},timestamp:new Date(now).toISOString(),
       data:{domain:'name-'+n+'.example',clientIp:'192.0.2.'+(1+n%100),queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2',ip:['1.1.1.1','8.8.8.8','9.9.9.9'][index]},
       destination:{lat:47,lng:8,countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index,organization:'Fixture-'+index}});
     if(reply.state==='complete')created++;
   }
   const second=Math.floor((now-base)/1000);
   if(second!==lastSecond){
     lastSecond=second;const t=performance.now();
     snapshot=live.snapshot({country:'FR',fromMs:Math.max(base,now-30000),toMs:now+1});
     times.push(performance.now()-t);
   }
 }
 const used=process.cpuUsage(cpu);times.sort((a,b)=>a-b);
 if(created!==rate*60 || snapshot.queries.some(q=>q.messages.length!==2))throw Error('Synthetic accounting mismatch');
 console.log(JSON.stringify({profile,fixture:'synthetic-virtual-60s-three-answers',node:process.version,platform:process.platform,arch:process.arch,
   inputQueries:created,completeRetained:live.records.size,jsonRetainedBytes:live.bytes,evicted:live.evicted,pending:live.pending.size,
   snapshotCount:times.length,snapshotMedianMs:times[Math.floor(times.length/2)],snapshotP95Ms:times[Math.ceil(times.length*.95)-1],
   totalComputeMs:performance.now()-started,processCpuMs:(used.user+used.system)/1000,rssObservedBytes:process.memoryUsage().rss,
   limitations:'Virtual time; RSS may include previous profiles; no DOM, MapLibre, collector, SQLite or DNS'}));
}
