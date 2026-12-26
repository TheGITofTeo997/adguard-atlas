import { DNSPoller as Poller } from '../server/dns-poller.js';

import { performance } from 'node:perf_hooks';
const now=Date.now();
let resolved=0,sent=0;
const poller=new Poller({async resolveCNAME(){resolved++;return ['1.1.1.1'];}},
 {getSource(){return {};},async lookup(){return {country:'Italy'};}},
 {maxProcessedIds:1000},{record(){}});
poller.activeConnections.set({readyState:1,bufferedAmount:1048577,send(){sent++;}},now-1);
const start=performance.now(),cpu=process.cpuUsage();
for(let i=0;i<10000;i++)await poller.processDNSEntry({timestamp:new Date(now),type:'HTTPS',domain:'fixture.example',answer:[]});
console.log(JSON.stringify({durationMs:Math.round(performance.now()-start),cpuMicros:process.cpuUsage(cpu),rssBytes:process.memoryUsage().rss,queries:10000,supplemental:resolved,sent}));

