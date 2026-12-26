import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import { createRequire } from 'node:module';import { once } from 'node:events';
import { createStore } from '../server/store.js';import { createAuth } from '../server/auth.js';
import { NetworkSegmentSettings } from '../server/network-segment-settings.js';
import { registerNetworkSegmentRoutes } from '../server/network-segment-routes.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url),express=require('express'),{chromium}=require('playwright');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segments-ui-'));let browser;
try {
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 for(const enabled of [false,true]) {
  const dir=path.join(root,String(enabled));const store=createStore(dir);let settings=new NetworkSegmentSettings(store);
  const proxy={snapshot:()=>settings.snapshot(),create:(...a)=>settings.create(...a),replace:(...a)=>settings.replace(...a),update:(...a)=>settings.update(...a),remove:(...a)=>settings.remove(...a)};
  const auth=createAuth({user:'fixture',password:'synthetic-only',secret:store.sessionSecret()});let cookie;auth.issue({cookie(name,value){cookie={name,value};}},false);
  const app=express(),requests=[];app.use((req,_res,next)=>{if(req.path.startsWith('/api/'))requests.push(req.method+' '+req.path);next();});
  app.get('/fixture',(_req,res)=>res.type('html').send(fs.readFileSync('public/index.html','utf8').replace('id="loading" class="loading"','id="loading" class="loading" hidden').replace('<script type="module" src="/app.js"></script>', '<script type="module">import {initNetworkSegments} from "/network-segments-ui.js";initNetworkSegments()('+enabled+');</script>')));
  app.use(express.static(path.resolve('public')));app.use(auth.require);registerNetworkSegmentRoutes(app,{enabled,settings:proxy,json:express.json({limit:'36kb',inflate:false})});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:390,height:844}});
  try {
   await context.addCookies([{...cookie,url:origin}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   await page.goto(origin+'/fixture');const panel=page.locator('#network-segments'),status=page.locator('#network-segment-status'),form=page.locator('#network-segment-form');
   assert.equal(requests.length,0);
   if(!enabled) {assert(await panel.isHidden());assert.equal(store.data.networkSegments,undefined);}
   else {
    await panel.locator(':scope > summary').click();await status.getByText(/Revision 0/).waitFor();assert.deepEqual(requests,['GET /api/v1/network/segments']);
    const fill=async(id,name,cidrs)=>{await form.locator('[name=id]').fill(id);await form.locator('[name=name]').fill(name);await form.locator('[name=cidrs]').fill(cidrs);};
    const save=async(method)=>{const wait=page.waitForResponse(r=>r.request().method()===method&&r.url().includes('/api/v1/network/segments'));await form.getByRole('button',{name:'Save segment'}).click();const r=await wait;await page.waitForFunction(()=>!document.querySelector('#network-segment-reload').disabled);return r;};
    const hostile='<img src=x onerror=alert(1)>';
    await fill('lan',hostile,'192.0.2.1/24\n2001:db8::1/32');assert.equal((await save('POST')).status(),200);
    await status.getByText(/Revision 1/).waitFor();assert.equal(await page.locator('#network-segment-list img').count(),0);assert((await page.locator('#network-segment-list').innerText()).includes(hostile));
    await page.getByRole('button',{name:'Edit lan',exact:true}).click();assert(await form.locator('[name=id]').evaluate(e=>e.readOnly));assert.equal(await form.locator('[name=cidrs]').inputValue(),'192.0.2.0/24\n2001:db8::/32');
    await form.locator('[name=name]').fill('Renamed');await form.locator('[name=vlanId]').fill('20');assert.equal((await save('PATCH')).status(),200);await status.getByText(/Revision 2/).waitFor();
    await page.getByRole('button',{name:'Edit lan',exact:true}).click();settings.update('lan',{name:'Other editor'},2);
    await form.locator('[name=name]').fill('Unsaved draft');assert.equal((await save('PATCH')).status(),409);
    assert.match(await status.innerText(),/edits are retained/);assert.equal(await form.locator('[name=name]').inputValue(),'Unsaved draft');
    await page.locator('#network-segment-reload').click();await status.getByText(/Revision 3/).waitFor();assert((await page.locator('#network-segment-list').innerText()).includes('Other editor'));
    await page.locator('#network-segment-new').click();await fill('duplicate','Duplicate','192.0.2.0/24');assert.equal((await save('POST')).status(),400);assert.match(await status.innerText(),/ambiguous-segment-cidr/);assert.equal(await form.locator('[name=id]').inputValue(),'duplicate');
    await page.getByRole('button',{name:'Edit lan',exact:true}).click();assert(await page.locator('#network-segment-delete').isDisabled());await page.locator('#network-segment-confirm').check();
    let response=page.waitForResponse(r=>r.request().method()==='DELETE');await page.locator('#network-segment-delete').click();assert.equal((await response).status(),200);await status.getByText(/Revision 4/).waitFor();assert.match(await page.locator('#network-segment-list').innerText(),/Unassigned/);
    settings=new NetworkSegmentSettings(createStore(dir));assert.equal(settings.snapshot().revision,4);assert.equal(settings.snapshot().config.segments.length,0);
    await page.reload();assert.equal(requests.filter(r=>r.startsWith('GET ')).length,2);await page.locator('#network-segments > summary').click();await status.getByText(/Revision 4/).waitFor();assert.equal(requests.filter(r=>r.startsWith('GET ')).length,3);
    await page.locator('#network-segment-new').click();await fill('new','Draft','10.0.0.0/8');const savedUpdate=proxy.create;proxy.create=()=>{throw Error('fixture-secret');};assert.equal((await save('POST')).status(),503);assert.equal(await form.locator('[name=name]').inputValue(),'Draft');assert.doesNotMatch(await status.innerText(),/fixture-secret/);proxy.create=savedUpdate;
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const size=await page.locator('#network-segment-confirm').boundingBox();assert(size.width<=20&&size.height<=20);
    await context.clearCookies();await page.locator('#network-segment-reload').click();await status.getByText(/Session expired/).waitFor();assert.equal(await form.locator('[name=name]').inputValue(),'Draft');
   }
   assert.deepEqual(errors,[]);console.log('PASS segments configuration real auth/store/API enabled='+enabled+' mobile, safe text, CRUD/revisions/restart');
  } finally {await context.close();await new Promise(r=>server.close(r));}
 }
} finally {if(browser)await browser.close();fs.rmSync(root,{recursive:true});}
