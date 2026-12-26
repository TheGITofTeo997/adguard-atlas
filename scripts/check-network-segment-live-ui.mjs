import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {once} from 'node:events';
import {DNSPoller} from '../server/dns-poller.js';import {createStore} from '../server/store.js';import {NetworkSegmentSettings} from '../server/network-segment-settings.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url),express=require('express'),{chromium}=require('playwright');
const app=express();app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));app.use(express.static(path.resolve('public')));
const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;let browser;
try {
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 for(const mode of [{segments:false,live:true},{segments:true,live:false},{segments:true,live:true}]) {
  const context=await browser.newContext({viewport:{width:1100,height:850}});let socket,reads=0;const errors=[];
  try {
   await context.addInitScript(()=>localStorage.setItem('atlas.settings.v1',JSON.stringify({lifetime:20,maxArcs:100,labels:false,pulse:false,colorMode:'segment'})));
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());if(url.origin===origin){
     if(url.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync('public/app.js','utf8')+'\nwindow.segmentFixture={map,arcs,renderLiveSnapshot};'});
     if(url.pathname==='/api/v1/geography/countries'&&route.request().method()==='HEAD')return route.fulfill({status:204,headers:{'X-Atlas-Live-Filters':mode.live?'1':'0','X-Atlas-Inspector':'1'}});
     if(url.pathname.startsWith('/api/')){reads++;return route.fulfill({status:404,json:{}});}return route.continue();
    }
    if(url.pathname.endsWith('style.json'))return route.fulfill({json:{version:8,sources:{},layers:[{id:'fixture',type:'background',paint:{'background-color':'#152532'}}]}});return route.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin);await page.locator('#loading').waitFor({state:'hidden'});
   await page.waitForFunction(()=>Boolean(window.segmentFixture));socket.send(JSON.stringify({type:'connected',config:{segmentsEnabled:mode.segments}}));
   const enabled=mode.segments&&mode.live;await page.waitForFunction(e=>document.querySelector('#segment-color-mode').hidden!==e,enabled);
   if(!enabled){assert(await page.locator('#segment-color-mode').isHidden());assert(await page.locator('#live-segment-control').isHidden());assert(await page.locator('#segment-dashboard').isHidden());}
   else {
    const settings=new NetworkSegmentSettings(createStore(null));settings.create({id:'lan',name:'Old LAN',cidrs:['192.0.2.0/24'],color:'#123456'},0);
    const p=new DNSPoller({}, {getSource:()=>({lat:0,lng:0}),lookup:async()=>({lat:47,lng:8,countryCode:'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500,organization:'Fixture Provider'})},{liveFiltersEnabled:true,segmentSettings:settings});p.broadcast=m=>socket.send(JSON.stringify(m));
    const send=async(client,domain)=>p.processDNSEntry({timestamp:new Date(),client,domain,type:'A',answer:['1.1.1.1','8.8.8.8'],status:'NOERROR',filtered:false,filteringKnown:true});
    await send('192.0.2.1','old.example');settings.update('lan',{name:'New LAN',color:'#abcdef'},1);await send('::ffff:192.0.2.2','new.example');await send('hostname.local','unknown.example');
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='3');await page.locator('#segment-color-mode').click();
    const dashboard=page.locator('#segment-dashboard'),dashboardStatus=page.locator('#segment-dashboard-status'),dashboardResults=page.locator('#segment-dashboard-results');await dashboard.locator(':scope > summary').click();await dashboardStatus.getByText(/^3 queries/).waitFor();assert.match(await dashboardResults.innerText(),/New countries: N.D/);assert.match(await dashboardResults.innerText(),/Fixture Provider/);
    await page.locator('#legend').getByText(/Old LAN.*rev 1/).waitFor();await page.locator('#legend').getByText(/New LAN.*rev 2/).waitFor();
    const colors=await page.evaluate(()=>window.segmentFixture.arcs.map(a=>[a.domain,a.segmentAssignment.color]));assert(colors.some(([d,c])=>d==='old.example'&&c==='#123456'));assert(colors.some(([d,c])=>d==='new.example'&&c==='#abcdef'));
    await page.locator('#live-filters > summary').click();const form=page.locator('#live-filter-form');await form.locator('[name=segment]').fill('lan');await form.getByRole('button',{name:'Apply live filters'}).click();
    await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='2');assert.equal(await page.locator('#log .log-row').count(),2);assert.equal(await page.evaluate(()=>window.segmentFixture.arcs.length),4);assert.doesNotMatch(await page.locator('#top').innerText(),/unknown.example/);
    const download=page.waitForEvent('download');await page.locator('#live-export').click();const artifact=await download,data=JSON.parse(fs.readFileSync(await artifact.path(),'utf8'));assert.equal(data.queryCount,2);assert.deepEqual(data.records.map(r=>r.segmentAssignment.revision),[1,2]);assert.equal(data.filters.segment,'lan');
    await page.locator('#live-inspect').click();await page.locator('#live-filter-status').getByText(/not stored in the ledger/).waitFor();assert.equal(reads,0);await page.evaluate(()=>window.segmentFixture.renderLiveSnapshot());assert.match(await page.locator('#live-filter-status').innerText(),/not stored in the ledger/);
    await form.locator('[name=segment]').fill('unassigned');await form.getByRole('button',{name:'Apply live filters'}).click();await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='1');assert.match(await page.locator('#log').innerText(),/unknown.example/);assert.match(await page.locator('#legend').innerText(),/Unassigned/);
    await page.locator('#live-map-view').selectOption('heatmap');await page.locator('#heatmap-status').getByText(/1 query-location cell hits/).waitFor();await page.locator('#live-map-view').selectOption('arcs');await form.getByRole('button',{name:'Reset live filters'}).click();await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='3');
    settings.create({id:'guest',name:'Guest',cidrs:['198.51.100.0/24'],color:'#dd4455'},2);await send('198.51.100.1','new.example');
    await p.processDNSEntry({timestamp:new Date(),client:'198.51.100.1',domain:'blocked.example',type:'A',answer:[],status:'NOERROR',filtered:true,filteringKnown:true});
    await dashboardStatus.getByText(/^5 queries/).waitFor();const guest=dashboardResults.locator('section').filter({has:page.getByRole('heading',{name:/Guest.*revision 3/})});assert.match(await guest.innerText(),/blocked 50.0% \(1\/2/);
    await dashboardResults.getByRole('button',{name:/new.example.*2 named segments/}).waitFor();
    await guest.getByRole('button',{name:/Filter guest/}).click();await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='2');assert.equal(await form.locator('[name=instance]').inputValue(),'default');assert.equal(await form.locator('[name=segment]').inputValue(),'guest');
    await dashboardResults.getByRole('button',{name:/new.example/}).click();await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='1');assert.equal(await form.locator('[name=domain]').inputValue(),'new.example');assert.equal(await page.locator('#log .log-row').count(),1);
    await form.getByRole('button',{name:'Reset live filters'}).click();await page.waitForFunction(()=>document.querySelector('#s-total').textContent==='5');
    await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(reads,0);
   }
   assert.deepEqual(errors,[]);console.log('PASS segment live real publisher/MapLibre segments='+mode.segments+' live='+mode.live+' revisions, map/log/top/export/heatmap');
  }finally{await context.close();}
 }
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
