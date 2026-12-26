import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const app=express();
app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));app.use(express.static(path.resolve('public')));
const server=app.listen(0,'127.0.0.1');await once(server,'listening');let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const live of [false,true]){
  const context=await browser.newContext({viewport:{width:1100,height:850}});let socket,heads=0,gets=0,id=0;const errors=[];
  try{
   await context.addInitScript(()=>{if(!localStorage.getItem('atlas.settings.v1'))localStorage.setItem('atlas.settings.v1',JSON.stringify({maxArcs:30,lifetime:20,anim:'fade',labels:true,pulse:true}));});
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin===origin){
     if(url.pathname==='/app.js'){
      let source=fs.readFileSync('public/app.js','utf8');
      if(process.env.ATLAS_BENCH_TRAFFIC==='true')source=source.replace('function frame(now) {','function frame(now) {const benchStarted=window.trafficBench?performance.now():0;')
       .replace("  src.setData({ type: 'FeatureCollection', features });","  src.setData({ type: 'FeatureCollection', features });if(window.trafficBench&&window.trafficBench.samples.length<24)window.trafficBench.samples.push({ms:performance.now()-benchStarted,vertices:features.filter(f=>f.properties.k==='arc').reduce((n,f)=>n+f.geometry.coordinates.length,0)});");
      return route.fulfill({contentType:'text/javascript',body:source+'\nwindow.trafficFixture={map,arcs,settings,onSettingChange,renderQuery,cap:()=>arcCap(),detail:()=>visualDetail,volume:()=>volumeView};window.trafficErrors=[];map.on("error",event=>window.trafficErrors.push(String(event.error?.message||"map-error")));'});
     }
     if(url.pathname==='/api/v1/geography/countries'){
      if(route.request().method()==='HEAD'){heads++;return route.fulfill({status:live?204:404,headers:{'X-Atlas-Live-Filters':live?'1':'0'}});}
      gets++;return route.fulfill({status:404});
     }
     if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});return route.continue();
    }
    if(url.pathname.endsWith('style.json'))return route.fulfill({json:{version:8,sources:{},layers:[{id:'fixture',type:'background'}]}});return route.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin);await page.locator('#loading').waitFor({state:'hidden'});await page.waitForFunction(()=>window.trafficFixture?.map.getLayer('arc-line'));
   if(live)await page.locator('#live-filters').waitFor({state:'visible'});
   socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:10}}));
   const controls=key=>page.locator('[data-setting='+key+']');
   async function setting(key,value){await page.locator('#btn-settings').click();await controls(key).setChecked(value);await page.locator('#settings-close').click();}
   await page.locator('#btn-settings').click();assert(!(await controls('volumeArcs').isChecked()));assert(!(await controls('adaptiveArcs').isChecked()));assert.equal(await controls('volumeArcs').isDisabled(),!live);await page.locator('#settings-close').click();
   function send(points){
    const queryId='traffic-'+(++id),timestamp=new Date().toISOString();
    points.forEach(([lat,lng],index)=>socket.send(JSON.stringify({type:'dns_query',queryId,timestamp,
     ...(live?{queryBatch:{index,size:points.length,instance:'fixture',acquisitionMode:'live'}}:{}),
     data:{domain:queryId+'.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
     destination:{lat,lng,geoSource:'Fixture',countryCode:lng>100?'JP':'FR'}})));
   }
   if(!live){
    await setting('adaptiveArcs',true);for(let i=0;i<9;i++)send([[47,8]]);
    await page.waitForFunction(()=>window.trafficFixture.detail().level==='reduced');await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='9');assert.equal(await page.locator('#s-total').innerText(),'9');
    assert.equal(await page.evaluate(()=>window.trafficFixture.map.getLayoutProperty('arc-glow','visibility')),'none');
    await setting('adaptiveArcs',false);await page.waitForFunction(()=>window.trafficFixture.detail().level==='normal');assert.equal(await page.locator('#s-total').innerText(),'9');
    if(process.env.ATLAS_BENCH_TRAFFIC==='true'){
     socket.send(JSON.stringify({type:'connected',config:{maxConcurrentArcs:1000}}));
     await page.evaluate(()=>{const f=window.trafficFixture;f.arcs.length=0;Object.assign(f.settings,{maxArcs:1000,lifetime:1000,labels:false,pulse:false,anim:'fade'});f.onSettingChange('lifetime');});
     await page.waitForFunction(()=>window.trafficFixture.cap()===1000);
     await page.evaluate(()=>{
      const f=window.trafficFixture,message={queryId:'bench',data:{domain:'bench.example',clientIp:'192.0.2.1',queryType:'A',filtered:false,provenance:'observed',status:'NOERROR'},destination:{lat:47,lng:8,geoSource:'Fixture',countryCode:'FR'}};
      while(f.arcs.length<1000)f.renderQuery(message,false,true);for(const arc of f.arcs)arc.t0=performance.now()-400000;
      window.trafficBench={samples:[]};
     });
     await page.waitForFunction(()=>window.trafficBench.samples.length>=12);
     const normal=await page.evaluate(()=>{const samples=window.trafficBench.samples.slice(0,12);window.trafficBench=null;return samples;});
     await page.evaluate(()=>{const f=window.trafficFixture;f.settings.adaptiveArcs=true;f.onSettingChange('adaptiveArcs');window.trafficBench={samples:[]};});
     await page.waitForFunction(()=>window.trafficBench.samples.length>=12);
     const reduced=await page.evaluate(()=>{const samples=window.trafficBench.samples.slice(0,12);window.trafficBench=null;return samples;});
     assert(normal.every(s=>s.vertices===48000));assert(reduced.every(s=>s.vertices===25000));
     const volume=await page.evaluate(async()=>{
      const {buildTrafficVolume}=await import('/traffic-visuals.js'),a={data:{provenance:'observed'},destination:{lat:47,lng:8,geoSource:'Fixture'}},b={data:{provenance:'observed'},destination:{lat:35,lng:139,geoSource:'Fixture'}};
      const snapshot={queries:Array.from({length:1000},()=>({query:{filtered:false},messages:[a,a,b]}))};const samples=[];let result;
      for(let i=0;i<10;i++){const started=performance.now();result=buildTrafficVolume(snapshot);samples.push(performance.now()-started);}
      return {samples,hits:result.hits,located:result.locatedQueries,cells:result.cells.size};
     });
     assert.equal(volume.hits,2000);assert.equal(volume.located,1000);assert.equal(await page.locator('#s-total').innerText(),'9');
     const summary=samples=>{const ms=samples.map(s=>typeof s==='number'?s:s.ms).sort((a,b)=>a-b);return {samples:ms.length,medianMs:ms[Math.floor(ms.length/2)],p95Ms:ms[Math.ceil(ms.length*.95)-1]};};
     const report={createdAt:new Date().toISOString(),scope:'Single local synthetic browser run; 12 frame-build + setData-enqueue CPU samples per mode, not complete GPU/frame/FPS or DNS/hardware benchmark',runtime:process.version,browser:browser.version(),inputs:Object.fromEntries(['public/app.js','public/traffic-visuals.js','scripts/check-traffic-visuals-ui.mjs'].map(file=>[file,createHash('sha256').update(fs.readFileSync(file)).digest('hex')])),activeArcs:1000,normal:{...summary(normal),vertices:48000},reduced:{...summary(reduced),vertices:25000},volume:{...summary(volume.samples),queries:1000,answerFrames:3000,hits:volume.hits,cells:volume.cells},queryTotal:9};
     fs.mkdirSync('docs/benchmark-results',{recursive:true});fs.writeFileSync('docs/benchmark-results/traffic-visuals.json',JSON.stringify(report,null,2)+'\n');console.log('BENCH traffic visuals '+JSON.stringify(report));
    }
   }else{
    send([[47,8],[47.2,8.2],[35,139]]);send([[47,8],[47.1,8.1]]);
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='2');
    await page.evaluate(()=>{for(const arc of window.trafficFixture.arcs)arc.t0=performance.now()-7000;});
    await page.waitForFunction(()=>window.trafficFixture.map.getStyle().sources.atlas.data.features.some(f=>f.properties.k==='arc'&&f.geometry.coordinates.length>25));
    assert.equal(await page.evaluate(()=>window.trafficFixture.map.getPaintProperty('arc-line','line-width')),2);
    await setting('volumeArcs',true);
    await page.waitForFunction(()=>window.trafficFixture.volume()?.maxHits===2);
    await page.waitForFunction(()=>{const arcs=window.trafficFixture.map.getStyle().sources.atlas.data.features.filter(f=>f.properties.k==='arc');return arcs.some(f=>f.properties.v===3)&&arcs.some(f=>f.properties.v===2);});
    assert.match(await page.locator('#traffic-visual-status').innerText(),/0–2 query hits per one-degree cell/);
    assert.equal(await page.locator('#s-total').innerText(),'2');assert.equal(await page.locator('#log .log-row').count(),2);
    await setting('adaptiveArcs',true);for(let i=0;i<4;i++)send([[47,8]]);
    await page.waitForFunction(()=>window.trafficFixture.detail().level==='reduced');
    await page.waitForFunction(()=>window.trafficFixture.map.getStyle().sources.atlas.data.features.filter(f=>f.properties.k==='arc').every(f=>f.geometry.coordinates.length<=25));
    assert.equal(await page.evaluate(()=>window.trafficFixture.map.getLayoutProperty('arc-glow','visibility')),'none');assert.equal(await page.locator('.map-label').count(),0);
    assert.deepEqual(await page.evaluate(()=>({pulse:window.trafficFixture.settings.pulse,labels:window.trafficFixture.settings.labels,glow:window.trafficFixture.settings.glow})),{pulse:true,labels:true,glow:4});
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='6');assert.equal(await page.locator('#s-total').innerText(),'6');
    await page.evaluate(()=>{for(const arc of window.trafficFixture.arcs.slice(0,6))arc.t0=performance.now()-21000;});
    await page.waitForFunction(()=>window.trafficFixture.detail().level==='normal');assert.equal(await page.locator('#s-total').innerText(),'6');
    await page.emulateMedia({reducedMotion:'reduce'});await page.waitForFunction(()=>window.trafficFixture.detail().static);
    await page.waitForFunction(()=>window.trafficFixture.map.getStyle().sources.atlas.data.features.filter(f=>f.properties.k==='arc').every(f=>f.geometry.coordinates.length<=13));
    await page.emulateMedia({reducedMotion:'no-preference'});await page.waitForFunction(()=>!window.trafficFixture.detail().static);
    await page.locator('#live-filters > summary').click();const downloading=page.waitForEvent('download');await page.locator('#live-export').click();
    const data=JSON.parse(fs.readFileSync(await(await downloading).path(),'utf8'));assert.equal(data.queryCount,6);assert.equal(data.records.length,6);
    await page.locator('#live-map-view').selectOption('heatmap');assert.match(await page.locator('#traffic-visual-status').innerText(),/paused in heatmap view/);
    await page.locator('#live-map-view').selectOption('arcs');await page.waitForFunction(()=>window.trafficFixture.volume()?.maxHits===6);
    await page.evaluate(()=>window.trafficFixture.map.setProjection({type:'globe'}));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await page.evaluate(()=>window.trafficFixture.map.getProjection().type),'globe');
    await page.evaluate(()=>window.trafficFixture.map.setStyle({version:8,sources:{},layers:[{id:'reset',type:'background'}]}));
    await page.waitForFunction(()=>Array.isArray(window.trafficFixture.map.getPaintProperty('arc-line','line-width')));
    await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.reload();await page.locator('#loading').waitFor({state:'hidden'});await page.locator('#live-filters').waitFor({state:'visible'});
    await page.waitForFunction(()=>window.trafficFixture?.map.getLayer('arc-line'));assert.equal(await page.evaluate(()=>window.trafficFixture.settings.volumeArcs),true);assert.equal(await page.evaluate(()=>window.trafficFixture.settings.adaptiveArcs),true);
    assert(Array.isArray(await page.evaluate(()=>window.trafficFixture.map.getPaintProperty('arc-line','line-width'))));
    assert.equal(heads,2);
   }
   assert.equal(gets,0);assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.trafficErrors),[]);
   console.log('PASS traffic volume/adaptive opt-in, data/export unchanged, effects restore, live='+live);
  }finally{await context.close();}
 }
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
