import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { heatmapNetworkHistory } from '../server/network-history-heatmap.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const app=express();
app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));
app.use(express.static(path.resolve('public')));
const server=app.listen(0,'127.0.0.1');await once(server,'listening');let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const [geography,live] of [[false,false],[true,false],[true,true]]){
  const context=await browser.newContext({viewport:{width:1100,height:850}});let socket,remote=0,reads=0;const errors=[];
  try{
   await context.addInitScript(active=>{
    if(active)localStorage.setItem('atlas.settings.v1',JSON.stringify({volumeArcs:true,adaptiveArcs:true}));
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(type,...args){if(/webgl/i.test(type))return null;return original.call(this,type,...args);};
   },geography&&live);
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin!==origin){remote++;return route.abort();}
    if(url.pathname==='/api/v1/geography/countries'){
     if(route.request().method()==='HEAD')return route.fulfill({status:geography?204:404,headers:{'X-Atlas-Live-Filters':live?'1':'0','X-Atlas-Network-History':'1'}});
     reads++;const to=Math.floor(Date.now()/60000)*60000,from=to-86400000;
     return route.fulfill({json:{window:'24h',unit:'observed-country-hit',unknownHits:null,currentMinuteExcluded:true,
      current:{fromMs:from,toMs:to,totalHits:1,coverage:'partial',knownGapCount:0},previous:{fromMs:from-86400000,toMs:from,totalHits:0,coverage:'unverified',knownGapCount:0},
      rows:[{country:'France',currentHits:1,previousHits:0,currentShare:1,previousShare:null,deltaHits:1}]}});
    }
    if(url.pathname==='/api/v1/geography/networks'){
     reads++;const toMs=Math.floor(Date.now()/3600000)*3600000,fromMs=toMs-86400000;
     const data=heatmapNetworkHistory({aggregation:'hourly-network-pattern',projectionScope:'network',coverage:'partial',upstreamComplete:false,currentHourExcluded:true,
      fromMs,toMs,matchedQueries:4,unknownFilterQueries:0,skippedQueries:0,captureUncertaintyHours:0,
      rows:[{count:4,query:{filtered:false,destinations:[{provenance:'observed',geoSource:'Fixture',geoVersion:'v1',lat:47,lng:8}]}}]});
     return route.fulfill({json:{...data,window:'24h',filters:{instance:'fixture',fromMs,toMs}}});
    }
    if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});
    return route.continue();
   });
   const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
   await page.goto(origin);await page.locator('#loading').waitFor({state:'hidden'});
   await page.locator('#map-unavailable-notice').waitFor({state:'visible'});
   assert.match(await page.locator('#map-unavailable-notice').innerText(),/Live data, filters and analytics remain usable/);
   assert.equal(await page.locator('#map canvas').count(),0);assert(await page.locator('#live-map-view').isDisabled());assert.equal(reads,0);
   const stamp=new Date().toISOString();
   for(let index=0;index<2;index++)socket.send(JSON.stringify({type:'dns_query',queryId:'fixture-one',timestamp:stamp,
    ...(live?{queryBatch:{index,size:2,instance:'fixture',acquisitionMode:'live'}}:{}),
    data:{domain:'fixture.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
    destination:{lat:47,lng:8,countryCode:index?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index}}));
   await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='1');assert.equal(await page.locator('#log .log-row').count(),1);
   if(live){
    await page.locator('#live-filters > summary').click();await page.locator('#live-filter-form [name=country]').fill('FR');
    await page.getByRole('button',{name:'Apply live filters'}).click();assert.equal(await page.locator('#s-total').innerText(),'1');
    const download=page.waitForEvent('download');await page.locator('#live-export').click();const file=await download;
    const exported=JSON.parse(fs.readFileSync(await file.path(),'utf8'));assert.equal(exported.queryCount,1);assert.equal(exported.records[0].destinations.length,1);
   }
   if(geography){
   await page.locator('#country-analytics > summary').click();await page.locator('#country-analytics-results').getByText('1. France',{exact:true}).waitFor();
   assert.match(await page.locator('#country-analytics-results').innerText(),/100%/);
   await page.locator('#historical-heatmap > summary').click();await page.getByRole('button',{name:'Read historical heatmap'}).click();
   await page.waitForFunction(()=>document.querySelector('#historical-heatmap-status').textContent.includes('4 query-location cell hits'));
   assert.equal(await page.locator('#historical-heatmap-results table').count(),1);assert(await page.locator('#historical-heatmap-show').isHidden());
   }else{assert(await page.locator('#country-analytics').isHidden());assert(await page.locator('#historical-heatmap').isHidden());}
   await page.locator('#btn-settings').click();await page.locator('#settings').waitFor({state:'visible'});
   assert(await page.locator('[data-setting=volumeArcs]').isDisabled());assert(await page.locator('[data-setting=adaptiveArcs]').isDisabled());
   if(geography&&live){assert(await page.locator('[data-setting=volumeArcs]').isChecked());assert(await page.locator('[data-setting=adaptiveArcs]').isChecked());}
   await page.locator('[data-preset=daylight]').click();await page.locator('#settings-close').click();
   await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.locator('#btn-settings').click();await page.locator('#settings').waitFor({state:'visible'});await page.locator('#settings-close').click();
   assert.equal(remote,0);assert.equal(reads,geography?2:0);assert.deepEqual(errors,[]);
   console.log('PASS real WebGL initialization failure: usable log/counters/filter/export/analytics/settings/mobile, zero basemap requests, geography='+geography+' live='+live);
  }finally{await context.close();}
 }
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
