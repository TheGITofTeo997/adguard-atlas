import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {createAuth} from '../server/auth.js';
import {registerBehaviorRoutes,BEHAVIOR_PATH} from '../server/security-behavior-routes.js';
import {createSecurityRuntime} from '../server/security-core-runtime.js';
import {SecurityAggregationBucket} from '../server/security-aggregation.js';
import {AnalyticsStore} from '../server/analytics-store.js';
import {StorageHealth} from '../server/storage-health.js';

const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),START=Date.UTC(2026,11,7,9),WIDTH=300000;
const scope={kind:'client',id:'192.0.2.1'},inspect={action:'inspect',scope};
const command=(action,revision=null)=>({action,scope,confirmation:'profile-'+action,revision});

async function fixture(t,behavior=true){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-behavior-api-'));
 const analyticsFile=path.join(dir,'analytics.sqlite'),file=path.join(dir,'security-core.sqlite');
 const storageHealth=new StorageHealth(analyticsFile,128*1024**2,0),store=new AnalyticsStore(analyticsFile);
 store.storageHealth=storageHealth;
 let at=START,cookie;
 const collector={instance:'fixture',bufferedEvents:0,bufferedBytes:0,maxBufferedEvents:2000,
  maxBufferedBytes:4194304,lastFlushError:null,stopping:false};
 const runtime=createSecurityRuntime({enabled:true,mode:'continuous',behavior,store,collector,file,storageHealth,now:()=>at});
 const auth=createAuth({user:'fixture',password:'synthetic-local',secret:'synthetic-behavior-session-only'});
 auth.issue({cookie(k,v){cookie=k+'='+v;}},false);
 const app=express();
 app.use(auth.require);
 registerBehaviorRoutes(app,{runtime,instance:'fixture',now:()=>at,json:express.json({limit:'2kb',inflate:false})});
 const server=app.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  await runtime.close();
  store.close();
  fs.rmSync(dir,{recursive:true,force:true});
 });
 const url='http://127.0.0.1:'+server.address().port+BEHAVIOR_PATH;
 const post=(body,headers={})=>fetch(url,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...headers},
  body:typeof body==='string'?body:JSON.stringify(body)});
 return {file,collector,runtime,service:runtime.capture.service,post,advance:ms=>at+=ms};
}
test('profile gates enforce literal opt-in, session, origin, pressure, size and strict confirmation before SQLite',async t=>{
 for(const flag of [false,'true']){
  const f=await fixture(t,flag);
  assert.equal((await f.post(inspect)).status,404);
  assert(!fs.existsSync(f.file));
 }
 const f=await fixture(t);
 assert.equal((await f.post(inspect,{Cookie:'',Accept:'application/json'})).status,401);
 assert.equal((await f.post(inspect,{Origin:'https://other.invalid'})).status,403);
 assert.equal((await f.post(inspect,{'Sec-Fetch-Site':'cross-site'})).status,403);
 assert.equal((await f.post(inspect,{'Content-Type':'text/plain'})).status,415);
 assert.equal((await f.post('a'.repeat(2200))).status,413);
 for(const body of [{},{...inspect,extra:true},command('reset'),command('remove'),command('enroll','a'.repeat(64)),
  {...command('reset','a'.repeat(64)),confirmation:'profile-remove'},{...inspect,scope:{kind:'client',id:'not-an-IP'}},
  {...inspect,scope:{...scope,extra:true}},{...inspect,scope:{kind:'instance',id:'other'}}]){
  assert.equal((await f.post(body)).status,400);
 }
 f.collector.bufferedEvents=f.collector.maxBufferedEvents;
 assert.equal((await f.post(command('enroll'))).status,503);
 assert.equal(f.service.stats().starts,0);
 assert(!fs.existsSync(f.file));
});
test('authenticated profile works end to end through Core scheduler, learning, revision and removal',async t=>{
 const f=await fixture(t),s=f.service;
 const enroll=await f.post(command('enroll'));
 assert.equal(enroll.status,200,await enroll.clone().text());
 assert.equal(enroll.headers.get('cache-control'),'no-store');
 const receipt=await enroll.json();
 assert.equal(receipt.registered,true);
 assert.equal((await f.post(command('enroll'))).status,429);
 const reservation=await s.reserveTickets();
 const b=new SecurityAggregationBucket({instance:'fixture',fromMs:START});
 b.record([{id:reservation.result.first,timestampMs:START+1000,mode:'live',client:scope.id,
  assignment:null,domain:'fixture.example',recordType:'AAAA',status:'NOERROR',filteringKnown:true,filtered:false}]);
 f.advance(1000);
 assert(!(await s.begin(START,1)).error);
 assert(!(await s.writeHot(START,1,b.checkpoint())).error);
 f.advance(WIDTH+120000);
 const quality={fromMs:START,toMs:START+WIDTH,coverage:'observed',collector:'ready'};
 for(let i=0;i<8;i++){
  const step=await s.step({quality});
  assert(step.result,JSON.stringify(step));
  if(step.result.state==='consumed')break;
  assert(i<7);
 }
 const response=await f.post(inspect);
 assert.equal(response.status,200,await response.clone().text());
 const value=await response.json();
 assert.equal(value.state,'learning');
 assert.equal(value.completeTraffic,false);
 assert.equal(value.evidence.queries,1);
 assert.equal(value.evidence.meanQueries,null);
 assert.deepEqual(value.evidence.recordTypes,[{type:'AAAA',share:1,meanShare:null}]);
 assert.equal(value.evidence.domains.estimatedCount,1);
 for(const secret of ['fixture.example','fixture',scope.id,'ruleKey','context','profile-unavailable'])
  assert(!JSON.stringify(value).includes(secret));
 assert.equal((await f.post(inspect)).status,429);
 assert.equal((await f.post(command('reset',receipt.revision))).status,409);
 f.advance(3100);
 const reset=await f.post(command('reset',value.revision));
 assert.equal(reset.status,200);
 const next=await reset.json();
 assert.notEqual(next.revision,value.revision);
 assert.equal((await(await f.post(inspect)).json()).evidence,null);
 f.advance(3100);
 assert.equal((await f.post(command('remove',next.revision))).status,200);
 assert.equal((await(await f.post(inspect)).json()).state,'unselected');
});
