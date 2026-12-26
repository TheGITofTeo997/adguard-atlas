import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const app=express();
app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));
app.use(express.static(path.resolve('public')));
const server=app.listen(0,'127.0.0.1');await once(server,'listening');let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const [geography,live]of [[false,false],[true,false],[true,true]])for(const mode of geography?['type','client','outcome']:['type','client']){
  const context=await browser.newContext({viewport:{width:1100,height:850}});let socket,gets=0,heads=0;const errors=[];
  try{
   await context.addInitScript(mode=>localStorage.setItem('atlas.settings.v1',JSON.stringify({colorMode:mode,maxArcs:30,lifetime:20,labels:false,pulse:false})),mode);
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin){
     if(url.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync('public/app.js','utf8')+
      '\nwindow.budgetFixture={map,arcs,settings,onSettingChange,renderQuery,counts:()=>({omitted:browserArcOmissions,evicted:browserArcEvictions,cap:arcCap()})};'});
     if(url.pathname==='/api/v1/geography/countries'){
      if(route.request().method()==='HEAD'){heads++;return route.fulfill({status:geography?204:404,headers:{'X-Atlas-Live-Filters':live?'1':'0'}});}
      gets++;return route.fulfill({status:404});
     }
     if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});
     return route.continue();
    }
    if(url.pathname.endsWith('style.json'))return route.fulfill({json:{version:8,sources:{},layers:[{id:'fixture',type:'background'}]}});
    return route.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin);await page.locator('#loading').waitFor({state:'hidden'});
   await page.waitForFunction(()=>window.budgetFixture?.map.getLayer('arc-line'));
   if(live)await page.locator('#live-filters').waitFor({state:'visible'});
   socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:10,targetFps:30}}));
   let id=0;
   function send(destinations=[{lat:47,lng:8},{lat:47.1,lng:8.1},{lat:35,lng:139}],filtered=false){
    const queryId='budget-'+(++id),timestamp=new Date().toISOString();
    for(const [index,destination]of destinations.entries())socket.send(JSON.stringify({type:'dns_query',queryId,timestamp,
     ...(live?{queryBatch:{index,size:destinations.length,instance:'fixture',acquisitionMode:'live'}}:{}),
     data:{domain:queryId+'.example',clientIp:'192.0.2.1',queryType:'A',status:filtered?'REFUSED':'NOERROR',filtered,provenance:'observed',elapsed:'2'},
     destination:destination?{...destination,countryCode:index===2?'JP':'FR',geoSource:'Fixture'}:null}));
   }
   for(let i=0;i<12;i++)send();
   await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='12');
   const budget=page.locator('#outcome-arc-budget');await budget.waitFor({state:'visible'});
   assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:26,evicted:0,cap:10});
   assert.equal(await page.evaluate(()=>window.budgetFixture.arcs.length),10);assert.equal(await page.locator('#log .log-row').count(),12);
   assert.match(await budget.innerText(),/26 arcs omitted.*query totals are unchanged/);
   send([{lat:100,lng:0}]);send([{lat:0,lng:181}]);send([null]);send([{lat:47,lng:8}],true);
   await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='16');
   assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:26,evicted:0,cap:10});
   assert.equal(await page.evaluate(()=>window.budgetFixture.arcs.length),10);assert.equal(await page.locator('#log .log-row').count(),16);
   socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:30,targetFps:60}}));
   await page.waitForFunction(()=>window.budgetFixture.counts().cap===30);
   for(let i=0;i<8;i++)send();
   await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='24');
   assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:30,evicted:0,cap:30});
   assert.equal(await page.evaluate(()=>window.budgetFixture.arcs.length),30);
   if(mode==='client')await page.evaluate(()=>{window.budgetFixture.settings.maxArcs=10;window.budgetFixture.onSettingChange('maxArcs');});
   else socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:10}}));
   await page.waitForFunction(()=>window.budgetFixture.arcs.length===10);
   assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:30,evicted:20,cap:10});
   assert.equal(await page.locator('#s-total').innerText(),'24');assert.equal(await page.locator('#log .log-row').count(),24);
   assert.match(await budget.innerText(),/20 active arcs removed by a lower limit/);
   await page.evaluate(()=>{const original=performance.now.bind(performance);performance.now=()=>original()+21000;});send();
   await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='25');
   assert.equal(await page.evaluate(()=>window.budgetFixture.arcs.length),3);
   assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:30,evicted:20,cap:10});
   if(live){
    await page.locator('#live-filters > summary').click();
    const downloading=page.waitForEvent('download');await page.locator('#live-export').click();
    const data=JSON.parse(fs.readFileSync(await(await downloading).path(),'utf8'));assert.equal(data.queryCount,25);assert.equal(data.records.length,25);
    await page.locator('#live-map-view').selectOption('heatmap');await budget.waitFor({state:'hidden'});
    await page.locator('#live-filter-form [name=country]').fill('AF');await page.getByRole('button',{name:'Apply live filters'}).click();
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='0');
    assert.deepEqual(await page.evaluate(()=>window.budgetFixture.counts()),{omitted:0,evicted:0,cap:10});
   }else{
    await page.getByRole('button',{name:mode==='client'?'Record type':'Client',exact:true}).click();
    assert(await budget.isVisible());assert.equal(await page.locator('#s-total').innerText(),'25');
   }
   if(process.env.ATLAS_BENCH_VISUAL==='true'&&!geography&&mode==='type'){
    socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:1000}}));
    await page.evaluate(()=>{window.budgetFixture.settings.maxArcs=1000;window.budgetFixture.settings.colorMode='type';window.budgetFixture.onSettingChange('maxArcs');window.budgetFixture.onSettingChange('colorMode');});
    await page.waitForFunction(()=>window.budgetFixture.counts().cap===1000);
    const measurement=await page.evaluate(()=>{
     const f=window.budgetFixture,total=document.querySelector('#s-total').textContent;
     const message={queryId:'bench-only',data:{domain:'bench.example',queryType:'A',clientIp:'192.0.2.1',filtered:false,provenance:'observed',status:'NOERROR'},destination:{lat:47,lng:8,geoSource:'Fixture',countryCode:'FR'}};
     while(f.arcs.length<1000)f.renderQuery(message,false,true);
     let expiryReads=0;for(const arc of f.arcs){let time=arc.t0;Object.defineProperty(arc,'t0',{configurable:true,get(){expiryReads++;return time;},set(value){time=value;}});}
     const before=f.counts(),started=performance.now();for(let i=0;i<50000;i++)f.renderQuery(message,false,true);
     return {attempts:50000,activeArcs:f.arcs.length,ms:performance.now()-started,expiryReads,omittedDelta:f.counts().omitted-before.omitted,queryTotalBefore:total,queryTotalAfter:document.querySelector('#s-total').textContent};
    });
    assert.equal(measurement.activeArcs,1000);assert.equal(measurement.omittedDelta,50000);assert.equal(measurement.expiryReads,0);assert.equal(measurement.queryTotalBefore,measurement.queryTotalAfter);
    fs.mkdirSync('docs/benchmark-results',{recursive:true});
    fs.writeFileSync('docs/benchmark-results/visual-arc-budget.json',JSON.stringify({createdAt:new Date().toISOString(),scope:'Single browser synthetic saturated-admission sample; production renderQuery with count=false; no WS parsing, full frame cost, DNS, backend, ARM or before/after baseline',runtime:process.version,platform:process.platform,arch:process.arch,inputs:Object.fromEntries(['public/app.js','scripts/check-visual-arc-budget.mjs'].map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')])),measurement},null,2)+'\n');
    console.log('BENCH saturated visual admission '+JSON.stringify(measurement));
   }
   assert.equal(heads,1);assert.equal(gets,0);assert.deepEqual(errors,[]);
   console.log('PASS visual cap all modes/limits/expiry/metrics geography='+geography+' live='+live+' mode='+mode);
  }finally{await context.close();}
 }
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
