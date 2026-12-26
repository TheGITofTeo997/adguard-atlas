import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {SecurityAggregationBucket as Bucket} from '../server/security-aggregation.js';
const START=Date.UTC(2026,11,7,9),results=[];
for(const [profile,rate]of [['Eco',10],['Balanced',25],['Performance',100]]){
 const b=new Bucket({instance:'fixture',fromMs:START}),total=rate*300,cpu=process.cpuUsage(),started=performance.now();let recordMs=0,maxBatchMs=0,peakRss=process.memoryUsage().rss;
 for(let i=0;i<total;i+=32){const facts=Array.from({length:Math.min(32,total-i)},(_,j)=>{const n=i+j;return {id:n+1,timestampMs:START+Math.floor(n/rate)*1000,mode:'live',client:'10.0.0.'+(n%128),assignment:{version:1,revision:1,scope:'prepared-observed-source',segmentId:'segment'+n%64,status:'assigned',reason:'configured-cidr',name:'Synthetic segment',color:'#123456'},domain:'domain'+n+'.example',recordType:n%4?'A':'TXT',status:n%10?'NOERROR':'NXDOMAIN',filteringKnown:true,filtered:n%20===0};});
  const at=performance.now(),reply=b.record(facts),elapsed=performance.now()-at;recordMs+=elapsed;maxBatchMs=Math.max(maxBatchMs,elapsed);assert.equal(reply.accepted,facts.length);peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 const at=performance.now(),checkpoint=b.checkpoint(),checkpointMs=performance.now()-at,restoreAt=performance.now(),restored=Bucket.restore(JSON.parse(JSON.stringify(checkpoint))),restoreMs=performance.now()-restoreAt,rows=restored.buckets({closed:true,collector:'ready',coverage:'observed'}),instance=rows.find(r=>r.bucket.scope.kind==='instance');
 assert.equal(instance.bucket.queries,total);assert.equal(rows.length,193);assert.equal(rows.filter(r=>r.bucket.scope.kind==='client').reduce((n,r)=>n+r.bucket.queries,0),total);assert.equal(rows.filter(r=>r.bucket.scope.kind==='segment').reduce((n,r)=>n+r.bucket.queries,0),total);assert.deepEqual(restored.record([{id:1,timestampMs:START,mode:'live',client:'10.0.0.0',assignment:null,domain:null,recordType:null,status:null,filteringKnown:null,filtered:null}]),{accepted:0,duplicates:1,ignored:0});
 const usage=process.cpuUsage(cpu);results.push({profile,syntheticRateLabel:rate,events:total,scopes:rows.length,recordMs,maxBatchMs,checkpointMs,restoreMs,checkpointBytes:Buffer.byteLength(JSON.stringify(checkpoint)),cpuMs:(usage.user+usage.system)/1000,totalMs:performance.now()-started,maxSampledRss:peakRss,domainMeasure:instance.evidence.distinctDomains});
}
const files=['server/security-aggregation.js','server/security-volume.js','server/client-identity.js','server/network-segments.js','public/network-segment-live.js','server/segment-history-receipts.js','server/segment-history-data.js','scripts/bench-security-aggregation.mjs'];
const report={createdAt:new Date().toISOString(),node:process.version,platform:process.platform,arch:process.arch,scope:'Single local warm-process functional microbenchmark, 128 IPs/64 segments/one five-minute bucket; rate labels generate counts without real-time pacing. No worker/store/collector/HTTP/DNS/ARM/sustained QPS/soak or production claim. RSS sampled for entire process, not isolated allocator peak; hashes cover selected inputs.',results,hashes:Object.fromEntries(files.map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))};
fs.mkdirSync('benchmark-results',{recursive:true});fs.writeFileSync('benchmark-results/security-aggregation.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
