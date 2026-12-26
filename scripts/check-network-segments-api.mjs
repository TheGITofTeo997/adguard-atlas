import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createStore } from '../server/store.js';
import { createAuth } from '../server/auth.js';
import { NetworkSegmentSettings } from '../server/network-segment-settings.js';
import { registerNetworkSegmentRoutes } from '../server/network-segment-routes.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url),express=require('express');
const base='/api/v1/network/segments',segment={id:'lan',name:'Synthetic LAN',cidrs:['192.0.2.1/24','2001:db8::1/32'],vlanId:10,color:'#aabbcc',icon:'computer',priority:0};
async function fixture(t,enabled=true,unavailable=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segment-api-')),store=createStore(dir);
 const auth=createAuth({user:'fixture',password:'synthetic-only',secret:store.sessionSecret()});let cookie;
 auth.issue({cookie(name,value){cookie=name+'='+value;}},false);
 let settings=enabled&&!unavailable?new NetworkSegmentSettings(store):null;
 const proxy={snapshot:()=>settings.snapshot(),create:(...a)=>settings.create(...a),replace:(...a)=>settings.replace(...a),update:(...a)=>settings.update(...a),remove:(...a)=>settings.remove(...a)};
 const app=express();app.use(auth.require);registerNetworkSegmentRoutes(app,{enabled,settings:unavailable?null:proxy,json:express.json({limit:'36kb',inflate:false})});
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true});});
 const request=(method='GET',body,extra={})=>fetch(origin+base+(extra.id?'/'+encodeURIComponent(extra.id):''),{method,headers:{Cookie:cookie,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...extra.headers},...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});
 return {store,request,origin,cookie,restart(){settings=new NetworkSegmentSettings(createStore(dir));},setFailure(){settings.store={update(){const e=Error('fixture-secret-path');e.code='ENOSPC';throw e;}};}};
}
test('session required and disabled preview is 404 with no settings write',async t=>{
 const f=await fixture(t,false);assert.equal((await fetch(f.origin+base,{headers:{Accept:'application/json'}})).status,401);
 for(const method of ['GET','POST','PUT','PATCH','DELETE']){const r=await f.request(method,method==='GET'?undefined:{revision:0},{id:['PATCH','DELETE'].includes(method)?'x':undefined});assert.equal(r.status,404);assert.equal(r.headers.get('cache-control'),'no-store');}
 assert.equal(f.store.data.networkSegments,undefined);
});
test('enabled but invalid saved settings is unavailable without changing persisted state',async t=>{
 const f=await fixture(t,true,true);assert.equal((await f.request()).status,503);assert.equal((await f.request('POST',{revision:0,segment})).status,503);assert.equal(f.store.data.networkSegments,undefined);
});
test('authenticated CRUD with normalization, revision conflicts, restart and delete',async t=>{
 const f=await fixture(t);let r=await f.request();assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal((await r.json()).revision,0);
 r=await f.request('POST',{revision:0,segment});assert.equal(r.status,200);let data=await r.json();assert.deepEqual(data.config.segments[0].cidrs,['192.0.2.0/24','2001:db8::/32']);
 assert.equal((await f.request('PATCH',{revision:0,patch:{name:'stale'}},{id:'lan'})).status,409);
 r=await f.request('PATCH',{revision:1,patch:{name:'Renamed'}},{id:'lan'});assert.equal(r.status,200);assert.equal((await r.json()).revision,2);
 f.restart();data=await(await f.request()).json();assert.equal(data.config.segments[0].name,'Renamed');assert.equal(data.revision,2);
 assert.equal((await f.request('DELETE',{revision:1},{id:'lan'})).status,409);
 assert.equal((await f.request('DELETE',{revision:2},{id:'lan'})).status,200);
 r=await f.request('PUT',{revision:3,config:{version:1,segments:[segment]}});assert.equal(r.status,200);assert.equal((await r.json()).revision,4);
 assert.equal((await f.request('DELETE',{revision:4},{id:'missing'})).status,404);
});
test('cross-origin, invalid content type and malformed/oversize JSON refused before mutation',async t=>{
 const f=await fixture(t);const body={revision:0,segment};
 for(const origin of ['https://foreign.example','null','ftp://127.0.0.1','http://[bad','http://127.0.0.1:1'])assert.equal((await f.request('POST',body,{headers:{Origin:origin}})).status,403);
 assert.equal((await f.request('POST',body,{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 assert.equal((await f.request('POST','revision=0',{headers:{'Content-Type':'application/x-www-form-urlencoded'}})).status,415);
 assert.equal((await f.request('POST','{"broken":')).status,400);
 assert.equal((await f.request('POST',JSON.stringify({padding:'x'.repeat(40000)}))).status,413);
 assert.equal((await f.request('POST',body,{headers:{Origin:f.origin}})).status,200);
 assert.equal((await(await f.request()).json()).revision,1);
});
test('full proposal validation rejects ambiguous CIDR, unknown fields and omitted revisions',async t=>{
 const f=await fixture(t);assert.equal((await f.request('POST',{revision:0,segment})).status,200);
 for(const body of [{segment},{revision:1,segment,extra:true},{revision:1,segment:{...segment,id:'other'}},{revision:1,segment:{...segment,id:'other',cidrs:['not-a-cidr']}}])assert.equal((await f.request('POST',body)).status,400);
 assert.equal((await f.request('PATCH',{revision:1,patch:{id:'change'}},{id:'lan'})).status,400);
 assert.equal((await f.request('PUT',{revision:1,config:{version:1,segments:[{...segment,name:'x'.repeat(33000)}]}})).status,400);
 const data=await(await f.request()).json();assert.equal(data.revision,1);assert.equal(data.config.segments.length,1);
});
test('write failure is sanitized and does not change model or revision',async t=>{
 const f=await fixture(t);await f.request('POST',{revision:0,segment});f.setFailure();
 const r=await f.request('DELETE',{revision:1},{id:'lan'});assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'segment-save-failed'});
 const data=await(await f.request()).json();assert.equal(data.revision,1);assert.equal(data.config.segments[0].id,'lan');
});
