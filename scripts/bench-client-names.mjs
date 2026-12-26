import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createStore} from '../server/store.js';import {ClientMetadata} from '../server/client-metadata.js';import {ClientNamesCapture,CLIENT_NAMES_BUDGET as B} from '../server/client-names-capture.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-names-bench-')),settingsFile=path.join(dir,'atlas.json');
try{
 let at=Date.UTC(2026,11,17,12),metadata;const store=createStore(dir);store.update({twofa:{secret:'synthetic-only'},sessionSecret:'synthetic-only'});metadata=new ClientMetadata(store,'fixture',{namesEnabled:true,now:()=>at});
 for(let i=0;i<256;i++)metadata.set('10.0.0.'+i,{alias:'Fixture '+i,icon:'computer'},i);
 const capture=new ClientNamesCapture({metadata,settingsFile,available:()=>true,now:()=>at}),row=(n,name)=>({client:'10.0.'+Math.floor(n/256)+'.'+n%256,client_info:{name}});
 for(let j=0;j<4;j++){capture.observePage(Array.from({length:128},(_,i)=>row(j*128+i,'n')));assert.equal(capture.tick().written,true);at+=B.intervalMs;}
 assert.equal(metadata.stats().registeredNames,512);const bytes=fs.statSync(settingsFile).size;store.update({syntheticPadding:'x'.repeat(Math.max(0,240*1024-bytes-32))});
 const cpu=process.cpuUsage(),started=performance.now(),samples=[];let rss=process.memoryUsage.rss();
 for(let j=0;j<5;j++){const begin=performance.now();capture.observePage(Array.from({length:128},(_,i)=>row((j%4)*128+i,'fixture-name-'+j)));const observed=performance.now();assert.equal(capture.tick().written,true);const ended=performance.now();samples.push({observeMs:observed-begin,flushMs:ended-observed});rss=Math.max(rss,process.memoryUsage.rss());at+=B.intervalMs;}
 const namesBeforeRemoval=metadata.stats().registeredNames,settingsBytes=fs.statSync(settingsFile).size,beginRemoval=performance.now();
 for(let batch=0;batch<2;batch++)capture.observePage(Array.from({length:256},(_,i)=>row(batch*256+i,'')));
 const stagedRemoval=performance.now();assert.equal(metadata.stats().pendingNameRemovals,512);assert.equal(capture.tick().written,true);const endedRemoval=performance.now();assert.equal(metadata.stats().registeredNames,0);
 const removal={observeMs:stagedRemoval-beginRemoval,flushMs:endedRemoval-stagedRemoval,removed:512,remainingNames:0,settingsBytes:fs.statSync(settingsFile).size};rss=Math.max(rss,process.memoryUsage.rss());
 capture.close();const usage=process.cpuUsage(cpu),inputs=['server/client-metadata.js','server/client-names-capture.js','server/adguard-client.js','server/store.js','scripts/bench-client-names.mjs'];
 const result={node:process.version,platform:process.platform,arch:process.arch,scope:'synthetic-settings-warm-local-filesystem-no-M0-HTTP-DNS-ARM',namesBeforeRemoval,overrides:metadata.stats().registeredOverrides,settingsBytes,samples,removal,maxFlushMs:Math.max(...samples.map(s=>s.flushMs)),cpuMs:(usage.user+usage.system)/1000,totalMs:performance.now()-started,maxSampledRss:rss,stats:capture.stats(),hashes:Object.fromEntries(inputs.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')]))};
 fs.mkdirSync('benchmark-results',{recursive:true});fs.writeFileSync('benchmark-results/client-names.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}finally{fs.rmSync(dir,{recursive:true});}
