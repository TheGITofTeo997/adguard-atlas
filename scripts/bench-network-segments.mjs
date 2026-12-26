import fs from 'node:fs';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { compileSegmentConfig } from '../server/network-segments.js';
const config = { version: 1, segments: Array.from({ length: 64 }, (_, i) => ({ id: 's'+i, name: 'Synthetic '+i,
 cidrs: [i+'.0.0.0/8', (i+64)+'.0.0.0/8', (0x2000+i).toString(16)+'::/16', (0x3000+i).toString(16)+'::/16'] })) };
const cpuStart = process.cpuUsage(), start = performance.now(), model = compileSegmentConfig(config), compileMs = performance.now()-start;
const cases = [
 {name:'IPv4 match',address:'127.1.2.3',expected:'s63'},
 {name:'IPv4 no match',address:'192.0.2.1',expected:null},
 {name:'IPv6 match',address:'303f:1234:5678:9abc:def0:1234:5678:9abc',expected:'s63'},
 {name:'IPv6 no match',address:'fd00:1234:5678:9abc:def0:1234:5678:9abc',expected:null}
];
let peakRss = process.memoryUsage().rss;
const results=[];
for(const fixture of cases) {
 for(let i=0;i<1000;i++)model.classify(fixture.address);
 const samples=[];
 for(let sample=0;sample<5;sample++) {
  const at=performance.now();
  for(let i=0;i<10000;i++)if(model.classify(fixture.address).segmentId!==fixture.expected)throw Error('classification mismatch');
  samples.push(performance.now()-at);peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 results.push({name:fixture.name,iterationsPerSample:10000,samplesMs:samples});
}
const inputs=Object.fromEntries(['server/network-segments.js','server/network-segment-settings.js','scripts/bench-network-segments.mjs'].map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
const cpu=process.cpuUsage(cpuStart);
const report={createdAt:new Date().toISOString(),scope:'Local pure classifier microbenchmark, 64 segments and 256 CIDRs; no collector, DNS, HTTP, SQLite, browser or ARM evidence',runtime:process.version,platform:process.platform,arch:process.arch,inputs,compileMs,configBytes:Buffer.byteLength(JSON.stringify(model.config)),results,peakSampledProcessRss:peakRss,cpuMs:(cpu.user+cpu.system)/1000,totalMs:performance.now()-start};
fs.writeFileSync('docs/benchmark-results/network-segments.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
