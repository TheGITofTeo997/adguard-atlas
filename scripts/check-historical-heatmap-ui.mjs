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
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-history-map-ui-')),H=3600000;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 for(const [enabled,live]of [[false,false],[true,false],[true,true]]){
  let at=Date.UTC(2026,11,13,12,15),reads=0,pressure=false,socket;const requests=[];
  const file=path.join(dir,enabled?'on-'+live+'.sqlite':'off.sqlite'),hour=Math.floor(at/H)-1;
  const service=createNetworkHistoryService({file,instance:'fixture',enabled,geographyEnabled:enabled,mode:'continuous',available:()=>true,now:()=>at});
  const pattern=canonicalNetworkQuery({instance:'fixture',client:'private-client',domain:'private.example',recordType:'A',status:'NOERROR',filtered:false,
   destinations:[{ip:'1.1.1.1',provenance:'observed',countryCode:'FR',geoSource:'Fixture',geoVersion:'v1',asn:64500,asnSource:'Fixture',lat:47,lng:8},
   {ip:'8.8.8.8',provenance:'observed',countryCode:'JP',geoSource:'Fixture',geoVersion:'v1',asn:64501,asnSource:'Fixture',lat:35,lng:139}]});
  if(enabled)assert.equal((await service.writeHour(hour,[{pattern,count:7}])).result.queries,7);
  const capture=enabled?{service:{stats:service.stats,rank(...args){reads++;return service.rank(...args);},heatmap(...args){reads++;return service.heatmap(...args);}}}:null;
  const auth=createAuth({user:'fixture',password:'synthetic-only',secret:'synthetic-map-session'});let cookie;
  auth.issue({cookie(name,value){cookie={name,value};}},false);
  const app=express();
  app.get('/fixture',(_req,res)=>res.type('html').send(fs.readFileSync('public/index.html','utf8')));
  app.get('/app.js',(_req,res)=>res.type('js').send(fs.readFileSync('public/app.js','utf8')+'\nwindow.mapFixture={map,renderLiveSnapshot};window.mapErrors=[];map.on("error",event=>window.mapErrors.push(String(event.error?.message||"map-error")));'));
  app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));
  app.use(express.static(path.resolve('public')));app.use(auth.require);
  app.use((req,_res,next)=>{if(req.path.startsWith('/api/v1/geography/'))requests.push(req.method+' '+req.originalUrl);next();});
  registerGeographyRoutes(app,{enabled:true,instance:'fixture',analyticsStore:{networkHistory:capture,liveFiltersEnabled:live,db:{prepare(){throw Error('No ledger access permitted');}}}});
  registerNetworkHistoryRoutes(app,{capture,instance:'fixture',json:express.json({limit:'24kb'}),now:()=>at,canRead:()=>!pressure});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,endpoint=origin+'/api/v1/geography/networks';
  const context=await browser.newContext({viewport:{width:1100,height:850}});
  try{
   assert.equal((await fetch(endpoint,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:'{"view":"heatmap"}'})).status,401);
   await context.addCookies([{...cookie,url:origin}]);await context.addInitScript(()=>localStorage.setItem('atlas.settings.v1',JSON.stringify({lifetime:20,maxArcs:100,labels:false,pulse:false,volumeArcs:true,adaptiveArcs:true})));
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin===origin)return route.continue();
    if(url.pathname.endsWith('style.json'))return route.fulfill({json:{version:8,sources:{},layers:[{id:'fixture',type:'background',paint:{'background-color':'#152532'}}]}});
    return route.abort();
   });
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   const discovery=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/geography/countries'));
   await page.goto(origin+'/fixture');await discovery;await page.locator('#loading').waitFor({state:'hidden'});
   const panel=page.locator('#historical-heatmap'),form=page.locator('#historical-heatmap-form'),status=page.locator('#historical-heatmap-status'),banner=page.locator('#historical-map-banner');
   assert.equal(reads,0);assert.deepEqual(requests,['HEAD /api/v1/geography/countries']);
   if(!enabled){assert(await panel.isHidden());assert(!fs.existsSync(file));}
   else{
    await panel.waitFor({state:'visible'});await panel.locator(':scope > summary').click();assert.equal(reads,0);
    let response=page.waitForResponse(endpoint);await form.getByRole('button').click();let data=await(await response).json();
    assert.equal(data.hits,14);assert.equal(data.locatedQueries,7);assert.equal(data.data.features.length,2);
    const show=page.locator('#historical-heatmap-show');await show.waitFor({state:'visible'});
    assert.equal(await page.evaluate(()=>Boolean(window.mapFixture.map.getLayer('atlas-heatmap-density'))),false);
    await show.click();await banner.waitFor({state:'visible'});
    await page.waitForFunction(()=>window.mapFixture.map.isSourceLoaded('atlas-heatmap'));
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getLayoutProperty('atlas-heatmap-density','visibility')),'visible');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getLayoutProperty('arc-line','visibility')),'none');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getStyle().sources['atlas-heatmap'].data.features.length),2);
    assert.match(await banner.innerText(),/live log and counters remain live/);
    const time=new Date().toISOString();socket.send(JSON.stringify({type:'dns_query',queryId:'live-one',timestamp:time,
     ...(live?{queryBatch:{index:0,size:1,instance:'fixture',acquisitionMode:'live'}}:{}),
     data:{domain:'live.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},destination:{lat:1,lng:1,countryCode:'FR',geoSource:'Fixture'}}));
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='1');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getStyle().sources['atlas-heatmap'].data.features.length),2);
    await page.evaluate(()=>window.mapFixture.map.setProjection({type:'globe'}));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getProjection().type),'globe');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getStyle().sources['atlas-heatmap'].data.features.length),2);
    await page.evaluate(()=>window.mapFixture.map.setStyle({version:8,sources:{},layers:[{id:'fixture-reset',type:'background'}]}));
    await page.waitForFunction(()=>window.mapFixture.map.getLayoutProperty('atlas-heatmap-density','visibility')==='visible');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getStyle().sources['atlas-heatmap'].data.features.length),2);
    await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator('#historical-map-clear').click();await banner.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getLayoutProperty('atlas-heatmap-density','visibility')),'none');
    assert.equal(await page.evaluate(()=>window.mapFixture.map.getLayoutProperty('arc-line','visibility')),'visible');
    await form.getByRole('button').click();assert.match(await status.innerText(),/60 seconds/);assert.equal(reads,1);
    async function advance(){at+=61000;await page.evaluate(()=>{const now=Date.now();Date.now=()=>now+61000;});}
    await advance();await form.locator('[name=country]').fill('FR');await form.locator('[name=asn]').fill('64501');
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();data=await(await response).json();assert.equal(data.hits,0);await show.waitFor({state:'visible'});
    await advance();await form.locator('[name=asn]').fill('64500');await form.locator('[name=window]').selectOption('7d');
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();data=await(await response).json();assert.equal(data.window,'7d');assert.equal(data.hits,7);await show.waitFor({state:'visible'});
    const shared=await context.request.post(endpoint,{data:{window:'24h'}});assert.equal(shared.status(),429);assert.equal(reads,3);
    await show.click();await banner.waitFor({state:'visible'});await advance();pressure=true;
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();assert.equal((await response).status(),503);
    await page.waitForFunction(()=>document.querySelector('#historical-heatmap-status').textContent.includes('network-history-deferred'));assert(await banner.isHidden());assert(await show.isHidden());
    assert.equal(reads,3);await advance();pressure=false;await service.writeHour(hour,[{pattern,count:7}],{incomplete:true});
    response=page.waitForResponse(endpoint);await form.getByRole('button').click();assert.equal((await response).status(),503);
    await page.waitForFunction(()=>document.querySelector('#historical-heatmap-status').textContent.includes('network-history-incomplete'));
    assert.equal(await page.locator('#historical-heatmap-results table').count(),0);assert(await show.isHidden());
    assert.deepEqual(await page.evaluate(()=>window.mapErrors),[]);
   }
   assert.deepEqual(errors,[]);console.log('PASS historical heatmap real auth/worker/SQLite/MapLibre enabled='+enabled+' live='+live);
  }finally{await context.close();await new Promise(r=>server.close(r));await service.close();}
 }
}finally{if(browser)await browser.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
