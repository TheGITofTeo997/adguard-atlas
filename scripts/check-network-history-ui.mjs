import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createAuth } from '../server/auth.js';
import { createNetworkHistoryService } from '../server/network-history-service.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { registerNetworkHistoryRoutes } from '../server/network-history-routes.js';
import { registerGeographyRoutes } from '../server/geography-routes.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-network-ui-'));
const groups=[{id:'fixture',name:'Fixture provider',asns:[64500,64501]}],H=3600000;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 for(const enabled of [false,true]){
  let at=Date.UTC(2026,11,13,12,15),reads=0,pressure=false;
  const file=path.join(dir,enabled?'on.sqlite':'off.sqlite'),hour=Math.floor(at/H)-1;
  const service=createNetworkHistoryService({file,instance:'fixture',enabled,geographyEnabled:enabled,mode:'continuous',available:()=>true,now:()=>at});
  const pattern=canonicalNetworkQuery({instance:'fixture',client:'private-client',domain:'private.example',recordType:'A',status:'NOERROR',filtered:false,
   destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',asn:64500,asnSource:'Fixture'},
   {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',asn:64501,asnSource:'Fixture'}]});
  if(enabled)assert.equal((await service.writeHour(hour,[{pattern,count:7}])).result.queries,7);
  const capture=enabled?{service:{stats:service.stats,rank(...args){reads++;return service.rank(...args);}}}:null;
  const auth=createAuth({user:'fixture',password:'synthetic-only',secret:'synthetic-local-session'});let cookie;
  auth.issue({cookie(name,value){cookie={name,value};}},false);
  const app=express(),requests=[];
  app.get('/fixture',(_req,res)=>{
   const html=fs.readFileSync('public/index.html','utf8').replace('id="loading" class="loading"','id="loading" class="loading" hidden')
    .replace('<script type="module" src="/app.js"></script>',`<script type="module">import {initCountryAnalytics} from '/country-analytics-ui.js';import {initNetworkHistory} from '/network-history-ui.js';const sync=initNetworkHistory(()=>${JSON.stringify(groups)});initCountryAnalytics((a,b,c,d,e,network)=>sync(network));</script>`);
   res.type('html').send(html);
  });
  app.use(express.static(path.resolve('public')));app.use(auth.require);
  app.use((req,_res,next)=>{if(req.path.startsWith('/api/v1/geography/'))requests.push(req.method+' '+req.originalUrl);next();});
  registerGeographyRoutes(app,{enabled,instance:'fixture',analyticsStore:{networkHistory:capture,db:{prepare(){throw Error('No ledger access permitted');}}}});
  registerNetworkHistoryRoutes(app,{capture,instance:'fixture',json:express.json({limit:'24kb'}),now:()=>at,canRead:()=>!pressure});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,endpoint=origin+'/api/v1/geography/networks';
  const context=await browser.newContext({viewport:{width:390,height:844}});
  try{
   assert.equal((await fetch(endpoint,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:'{}'})).status,401);
   assert.equal(reads,0);await context.addCookies([{...cookie,url:origin}]);
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   const discovery=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/geography/countries'));
   await page.goto(origin+'/fixture');await discovery;
   const panel=page.locator('#network-history'),form=page.locator('#network-history-form'),status=page.locator('#network-history-status'),results=page.locator('#network-history-results');
   assert.deepEqual(requests,['HEAD /api/v1/geography/countries']);assert.equal(reads,0);
   if(!enabled){assert(await panel.isHidden());assert(!fs.existsSync(file));assert.equal((await context.request.post(endpoint,{data:{}})).status(),404);}
   else{
    const oversized=await context.request.post(endpoint,{data:{groups:'x'.repeat(25000)}});
    assert.equal(oversized.status(),413);assert.deepEqual(await oversized.json(),{error:'network-history-invalid-body'});assert.equal(reads,0);
    const malformed=await context.request.post(endpoint,{headers:{'Content-Type':'application/json'},data:'{'});
    assert.equal(malformed.status(),400);assert.deepEqual(await malformed.json(),{error:'network-history-invalid-body'});
    await panel.waitFor({state:'visible'});await panel.locator(':scope > summary').click();await page.waitForTimeout(100);
    assert.equal(reads,0);assert.deepEqual(JSON.parse(await form.locator('[name=groups]').inputValue()),groups);
    let response=page.waitForResponse(endpoint);await form.getByRole('button',{name:'Read network history'}).click();
    let data=await(await response).json();assert.equal(data.providers[0].hits,7);assert.equal(data.asns.length,2);
    await results.locator('section').first().waitFor();assert.equal(await results.locator('section').count(),3);
    assert.match(await status.innerText(),/7 eligible queries/);assert.match(await status.innerText(),/completeness unknown/);
    assert.doesNotMatch(await results.innerText(),/private-client|private.example|1.1.1.1|ips ·|clients ·|domains ·/);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await form.getByRole('button').click();assert.match(await status.innerText(),/60 seconds/);assert.equal(reads,1);
    async function advance(){at+=61000;await page.evaluate(()=>{const now=Date.now();Date.now=()=>now+61000;});}
    await advance();await form.locator('[name=country]').fill('FR');await form.locator('[name=asn]').fill('64501');
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();data=await(await response).json();assert.equal(data.eligibleQueries,0);
    await page.waitForFunction(()=>document.querySelector('#network-history-status').textContent.includes('0 eligible queries'));
    await advance();await form.locator('[name=asn]').fill('64500');await form.locator('[name=window]').selectOption('7d');
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();data=await(await response).json();assert.equal(data.window,'7d');assert.equal(data.asns.length,1);assert.equal(data.providers[0].hits,7);
    await advance();pressure=true;response=page.waitForResponse(endpoint);await form.getByRole('button').click();assert.equal((await response).status(),503);
    await page.waitForFunction(()=>document.querySelector('#network-history-status').textContent.includes('network-history-deferred'));assert.equal(reads,3);assert.equal(await results.locator('section').count(),0);
    await advance();pressure=false;await service.writeHour(hour,[{pattern,count:7}],{incomplete:true});
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();assert.equal((await response).status(),503);
    await page.waitForFunction(()=>document.querySelector('#network-history-status').textContent.includes('network-history-incomplete'));
    const before=reads;await page.waitForTimeout(200);assert.equal(reads,before);
   }
   assert.deepEqual(errors,[]);
  }finally{await context.close();await new Promise(r=>server.close(r));await service.close();}
 }
 console.log('Network history browser off/on: auth, one shared HEAD, explicit reads, weighted providers, same-IP filters, 24h/7d, cooldown, pressure, incomplete refusal, no polling or raw access passed.');
}finally{
 if(browser)await browser.close();
 for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);
}
