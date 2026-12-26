import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createAuth } from '../server/auth.js';
import { CountryFirstSeen } from '../server/country-first-seen.js';
import { registerCountryFirstSeenRoutes } from '../server/geography-routes.js';
import { AnalyticsStore } from '../server/analytics-store.js';
import { createGeographyDetail } from '../server/geography-detail.js';
import { registerGeographyDetailRoutes } from '../server/geography-detail-routes.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-inspector-'));
const store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
store.firstSeen=new CountryFirstSeen(path.join(dir,'first.sqlite'),{instance:'fixture',maxPending:100});
const event={client:'192.0.2.1',domain:'fixture.example',type:'A',status:'NOERROR',filtered:false,answer:['1.1.1.1','8.8.8.8','9.9.9.9']};
store.commitPage('fixture',[{...event,timestamp:new Date(1000),timestampRaw:new Date(1000).toISOString()}],{newScan:true,scan:null});
store.complete(1,event.answer.map((ip,index)=>({ip,destination:{countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index,organization:'Fixture-'+index}})));
let browser;
try {
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 for(const enabled of [false,true]){
   let clock=0,pressure=false;
   const service=enabled?createGeographyDetail({file:path.join(dir,'analytics.sqlite'),enabled:true,mode:'continuous',available:()=>!pressure,now:()=>clock}):null;
   const auth=createAuth({user:'fixture',password:'fixture-password',secret:'local-synthetic-only'});
   let cookie;
   auth.issue({cookie(name,value){cookie={name,value};}},false);
   const app=express(),requests=[];
   app.get('/fixture',(_req,res)=>{
     const html=fs.readFileSync('public/index.html','utf8').replace('id="loading" class="loading"','id="loading" class="loading" hidden').replace('<script type="module" src="/app.js"></script>',`<script type="module">import {initCountryFirstSeen} from '/country-first-seen-ui.js';import {initCountryInspector} from '/country-inspector-ui.js';initCountryFirstSeen()(${enabled});initCountryInspector()(${enabled});</script>`);
     res.type('html').send(html);
   });
   app.use(express.static(path.resolve('public')));
   app.use(auth.require);
   app.use((req,_res,next)=>{if(req.path.startsWith('/api/v1/geography/'))requests.push(req.method+' '+req.path);next();});
   registerGeographyDetailRoutes(app,{service,instance:'fixture',now:()=>31000});
   registerCountryFirstSeenRoutes(app,enabled?store.firstSeen:null);
   const server=app.listen(0,'127.0.0.1');
   await once(server,'listening');
   const origin='http://127.0.0.1:'+server.address().port,endpoint=origin+'/api/v1/geography/detail';
   const context=await browser.newContext({viewport:{width:390,height:844}});
   try{
     for(const method of ['GET','HEAD'])assert.equal((await fetch(endpoint,{method,headers:{Accept:'application/json'}})).status,401);
     for(const method of ['GET','HEAD'])assert.equal((await fetch(origin+'/api/v1/geography/first-seen',{method,headers:{Accept:'application/json'}})).status,401);
     assert.equal(requests.length,0);
     await context.addCookies([{...cookie,url:origin}]);
     assert.equal((await context.request.head(endpoint)).status(),enabled?204:404);
     if(enabled){
       for(const query of ['?seconds=60','?country=France','?asn=-1','?asn=1&asn=2','?instance=other','?raw=1','?fromMs=0','?seconds=30&toMs=1000']){
         assert.equal((await context.request.get(endpoint+query)).status(),400,query);
       }
       assert.equal((await context.request.get(endpoint+'?segment=lab')).status(),400);
     }
     requests.length=0;
     const page=await context.newPage(),errors=[];
     page.on('pageerror',err=>errors.push(err.message));
     await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
     await page.goto(origin+'/fixture');
     const panel=page.locator('#country-inspector');
     if(!enabled){await page.waitForTimeout(100);assert.equal(await panel.isVisible(),false);assert.equal(requests.length,0);}
     else{
       await panel.waitFor({state:'visible'});
       const firstPanel=page.locator('#country-first-seen');
       assert.equal(await firstPanel.isVisible(),true);
       const firstResponse=page.waitForResponse(origin+'/api/v1/geography/first-seen');
       await firstPanel.locator(':scope > summary').click();
       const first=await firstResponse;assert.equal(first.status(),200);
       const history=await first.json();assert.equal(history.rows.length,2);
       assert(history.rows.every(row=>row.newLiveAt===null));
       await page.locator('#first-seen-results').getByText(/France/).waitFor();
       assert.equal((await context.request.get(origin+'/api/v1/geography/first-seen?country=FR')).status(),400);
       await firstPanel.getByRole('button',{name:'Refresh countries'}).click();
       assert.match(await page.locator('#first-seen-status').innerText(),/one minute/);
       await firstPanel.locator(':scope > summary').click();
       requests.length=0;
       await panel.locator(':scope > summary').click();
       assert.equal(requests.length,0);
       await panel.locator('[name=country]').fill('FR');
       const response=page.waitForResponse(r=>r.url().startsWith(endpoint));
       await panel.getByRole('button',{name:'Apply filters'}).click();
       const reply=await response;assert.equal(reply.status(),200);
       const data=await reply.json();
       assert.equal(data.countryHits,1);assert.equal(data.denominatorCountryHits,2);
       assert.equal(data.asns.length,2);
       assert.equal(reply.headers()['cache-control'],'no-store');
       await page.locator('#inspector-results').getByText(/1 matching queries/).waitFor();
       assert.equal(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
       await page.locator('#inspector-results').getByText('Filtered log',{exact:true}).click();
       assert.match(await page.locator('#inspector-results').innerText(),/fixture.example/);
       const count=requests.length;
       await panel.getByRole('button',{name:'Apply filters'}).click();
       assert.match(await page.locator('#inspector-status').innerText(),/one minute/);
       assert.equal(requests.length,count);
       assert.equal((await context.request.get(endpoint)).status(),429);
       clock+=60001;pressure=true;
       assert.equal((await context.request.get(endpoint)).status(),503);
       pressure=false;
       const crossed=await context.request.get(endpoint+'?country=FR&asn=64502');
       assert.equal(crossed.status(),200);assert.equal((await crossed.json()).matchedQueries,0);
       await page.evaluate(()=>document.dispatchEvent(new CustomEvent('atlas-inspect-country',{detail:'JP'})));
       assert.equal(await panel.locator('[name=country]').inputValue(),'JP');
       assert.equal(await page.locator('#inspector-results').innerText(),'');
       clock+=60001;
       await page.reload();
       await page.locator('#country-inspector').waitFor({state:'visible'});
       await page.evaluate(()=>document.dispatchEvent(new CustomEvent('atlas-inspect-filters',{detail:{fromMs:1000,toMs:31000,country:'FR',excludeLocal:true}})));
       assert.equal(await page.locator('#inspector-form [name=seconds]').inputValue(),'fixed');
       const copied=page.waitForResponse(r=>r.url().startsWith(endpoint));
       await page.locator('#inspector-form').getByRole('button',{name:'Apply filters'}).click();
       const copiedResponse=await copied;assert.equal(copiedResponse.status(),200);
       const copiedData=await copiedResponse.json();
       assert.equal(copiedData.filters.fromMs,1000);assert.equal(copiedData.filters.toMs,31000);
       assert.equal(copiedData.filters.excludeLocal,true);assert.equal(copiedData.matchedQueries,1);
     }
     assert.deepEqual(errors,[]);
     console.log('PASS real auth/SQLite/worker + inspector UI enabled='+enabled);
   }finally{
     await context.close();await service?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
   }
 }
}finally{
 await browser?.close();store.close();
 for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));
 fs.rmdirSync(dir);
}
