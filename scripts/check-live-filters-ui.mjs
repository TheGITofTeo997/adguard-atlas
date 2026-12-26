import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const app=express();
app.use('/vendor/maplibre-gl',express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')),'dist')));
app.use(express.static(path.resolve('public')));
const server=app.listen(0,'127.0.0.1');await once(server,'listening');
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const origin='http://127.0.0.1:'+server.address().port;
 for(const enabled of [false,true]){
  const context=await browser.newContext({viewport:{width:1100,height:850}});
  try{
   let socket,gets=0;const errors=[];
   await context.addInitScript(()=>localStorage.setItem('atlas.settings.v1',JSON.stringify({lifetime:20,maxArcs:100,labels:false,pulse:false})));
   await context.routeWebSocket('**/ws',ws=>{socket=ws;});
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin){
      if(url.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync('public/app.js','utf8')+'\nwindow.liveFixture={map,arcs,getStore:()=>liveQueries,renderLiveSnapshot,renderTop,renderLegend,renderSidebarStats};window.liveMapErrors=[];map.on("error",event=>window.liveMapErrors.push(String(event.error?.message||event.error||"map-error")));'});
      if(url.pathname==='/api/v1/geography/countries'){
        if(route.request().method()==='HEAD')return route.fulfill({status:enabled?204:404,headers:{'X-Atlas-Live-Filters':enabled?'1':'0','X-Atlas-Inspector':enabled?'1':'0'}});
        gets++;return route.fulfill({status:404});
      }
      if(url.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});
      return route.continue();
    }
    if(url.pathname.endsWith('style.json'))return route.fulfill({json:{version:8,sources:{},layers:[{id:'fixture',type:'background',paint:{'background-color':'#152532'}}]}});
    return route.abort();
   });
   const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin);await page.locator('#loading').waitFor({state:'hidden'});
   if(enabled)await page.locator('#live-filters').waitFor({state:'visible'});
   else await page.waitForTimeout(100);
   const send=(id,index,size=3)=>socket.send(JSON.stringify({
     type:'dns_query',queryId:id,timestamp:new Date().toISOString(),
     ...(enabled?{queryBatch:{index,size,instance:'fixture'}}:{}),
     data:{domain:'fixture.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
     destination:{lat:47,lng:8,countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index}
   }));
   // All frames of one query share the same timestamp.
   const batch=(id,acquisitionMode='unknown')=>{
    const time=new Date().toISOString();
    for(let i=0;i<3;i++)socket.send(JSON.stringify({type:'dns_query',queryId:id,timestamp:time,
      ...(enabled?{queryBatch:{index:i,size:3,instance:'fixture',acquisitionMode}}:{}),
      data:{domain:'fixture.example',clientIp:'192.0.2.1',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
      destination:{lat:47,lng:8,countryCode:i===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+i,organization:'Fixture Network'}}));
   };
   batch('one');
   await page.waitForFunction(()=>document.getElementById('s-total').textContent==='1');
   assert.equal(await page.locator('#log .log-row').count(),1);
   if(enabled){
    await page.locator('#live-filters > summary').click();
    const form=page.locator('#live-filter-form');
    await form.locator('[name=country]').fill('FR');
    await form.getByRole('button',{name:'Apply live filters'}).click();
    await page.waitForFunction(()=>window.liveFixture.arcs.length===2);
    assert.equal(await page.locator('#log .log-row').count(),1);
    assert.match(await page.locator('#top').innerText(),/fixture.example/);
    const downloading=page.waitForEvent('download');
    await page.getByRole('button',{name:'Export displayed JSON'}).click();
    const downloaded=await downloading;
    const data=JSON.parse(fs.readFileSync(await downloaded.path(),'utf8'));
    assert.equal(data.queryCount,Number(await page.locator('#s-total').innerText()));
    assert.equal(data.records.length,1);assert.equal(data.records[0].destinations.length,2);
    assert(data.records[0].destinations.every(d=>d.countryCode==='FR'));
    await page.getByRole('button',{name:'Inspect this interval'}).click();
    assert.equal(await page.locator('#inspector-form [name=country]').inputValue(),'FR');
    assert.equal(await page.locator('#inspector-form [name=seconds]').inputValue(),'fixed');
    assert.equal(gets,0);
    await page.locator('#live-map-view').selectOption('heatmap');
    await page.waitForFunction(()=>window.liveFixture.map.getLayer('atlas-heatmap-density')?.type==='heatmap');
    assert.equal(await page.evaluate(()=>window.liveFixture.map.getLayoutProperty('atlas-heatmap-density','visibility')),'visible');
    assert.equal(await page.evaluate(()=>window.liveFixture.map.getLayoutProperty('arc-line','visibility')),'none');
    assert.match(await page.locator('#heatmap-status').innerText(),/1 query-location cell hits/);
    await page.waitForFunction(()=>window.liveFixture.map.isSourceLoaded('atlas-heatmap'));
    assert.equal(await page.evaluate(()=>window.liveFixture.map.getStyle().sources['atlas-heatmap'].data.features[0].properties.hits),1);
    assert.deepEqual(await page.evaluate(()=>window.liveMapErrors),[]);
    assert.equal(await page.locator('#heatmap-legend').isVisible(),true);
    await page.evaluate(()=>window.liveFixture.map.setProjection({type:'globe'}));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.evaluate(()=>window.liveFixture.map.setStyle({version:8,sources:{},layers:[{id:'heatmap-fixture',type:'background',paint:{'background-color':'#152532'}}]}));
    await page.waitForFunction(()=>window.liveFixture.map.getLayer('atlas-heatmap-density')&&window.liveFixture.map.isStyleLoaded());
    assert.equal(await page.evaluate(()=>window.liveFixture.map.getLayoutProperty('atlas-heatmap-density','visibility')),'visible');
    await page.waitForFunction(()=>window.liveFixture.map.isSourceLoaded('atlas-heatmap'));
    assert.deepEqual(await page.evaluate(()=>window.liveMapErrors),[]);
    await page.locator('#live-map-view').selectOption('arcs');
    await page.waitForFunction(()=>window.liveFixture.arcs.length===2);
    assert.equal(await page.evaluate(()=>window.liveFixture.map.getLayoutProperty('arc-line','visibility')),'visible');
    const network=page.locator('#network-intelligence');
    assert.equal(await page.locator('#network-results').innerText(),'');
    await network.locator(':scope > summary').click();
    await network.getByText('AS64500 · 1 hits',{exact:true}).waitFor();
    await network.getByText('AS64501 · 1 hits',{exact:true}).waitFor();
    assert.equal(await network.getByText('AS64502 · 1 hits',{exact:true}).count(),0);
    await network.getByText('Configure provider groups',{exact:true}).click();
    await page.locator('#provider-groups').fill(JSON.stringify([{id:'fixture',name:'Fixture provider',asns:[64500,64501]}]));
    await network.getByRole('button',{name:'Save provider groups'}).click();
    await network.getByText('Fixture provider · 1 hits',{exact:true}).waitFor();
    await page.locator('#provider-groups').fill(JSON.stringify([{id:'fixture',name:'Bad',asns:[64500,64500]}]));
    await network.getByRole('button',{name:'Save provider groups'}).click();
    assert.match(await page.locator('#provider-config-status').innerText(),/Invalid configuration/);
    assert.equal(await network.getByText('Fixture provider · 1 hits',{exact:true}).count(),1);
    await network.locator(':scope > summary').click();
    await form.locator('[name=asn]').fill('64502');
    await form.getByRole('button',{name:'Apply live filters'}).click();
    await page.waitForFunction(()=>document.getElementById('s-total').textContent==='0');
    assert.equal(await page.evaluate(()=>window.liveFixture.arcs.length),0);
    assert.equal(await page.locator('#log .log-row').count(),0);
    await form.getByRole('button',{name:'Reset live filters'}).click();
    await page.waitForFunction(()=>document.getElementById('s-total').textContent==='1');
    assert.equal(await page.evaluate(()=>window.liveFixture.arcs.length),3);
    await form.locator('[name=country]').fill('JP');
    await form.getByRole('button',{name:'Apply live filters'}).click();
    await page.reload();await page.locator('#live-filters').waitFor({state:'visible'});
    assert.equal(await form.locator('[name=country]').inputValue(),'JP');
    assert.equal(JSON.parse(await page.locator('#provider-groups').inputValue())[0].id,'fixture');
    batch('reload');
    await page.waitForFunction(()=>document.getElementById('s-total').textContent==='1');
    assert.equal(await page.evaluate(()=>window.liveFixture.arcs.length),1);
    const watch=page.locator('#country-watchlist');
    await watch.locator(':scope > summary').click();
    await page.locator('#watched-countries').fill('FR, JP');
    await page.locator('#watchlist-notices-enabled').check();
    await watch.getByRole('button',{name:'Save watchlist'}).click();
    assert.equal(await page.locator('#watchlist-notices p').count(),0);
    await watch.getByRole('button',{name:/France.*live hits/}).click();
    assert.equal(await form.locator('[name=country]').inputValue(),'FR');
    assert.equal(await page.locator('#watchlist-notices p').count(),0);
    await watch.getByRole('button',{name:/Japan.*live hits/}).click();
    await page.waitForTimeout(20);
    batch('watch-new','live');
    await page.waitForFunction(()=>document.querySelectorAll('#watchlist-notices p').length===1);
    batch('watch-new','live');
    await page.waitForTimeout(1100);
    assert.equal(await page.locator('#watchlist-notices p').count(),1);
    send('partial',0);
    await page.waitForFunction(()=>document.getElementById('live-filter-status').textContent.includes('incomplete 1'));
    assert.equal(gets,0);
    await page.reload();await page.locator('#live-filters').waitFor({state:'visible'});
    assert.equal(await page.locator('#watched-countries').inputValue(),'FR, JP');
    assert.equal(await page.locator('#watchlist-notices-enabled').isChecked(),false);
    assert.equal(await page.locator('#watchlist-notices p').count(),0);
    batch('after-watch-reload');
    await page.waitForFunction(()=>document.getElementById('s-total').textContent==='1');
    if(process.env.ATLAS_BENCH_RENDERING==='true'){
      const measurements=await page.evaluate(()=>{
        const fixture=window.liveFixture,store=fixture.getStore();
        const time=new Date().toISOString();
        for(let n=0;n<1000;n++)for(let index=0;index<3;index++)store.accept({queryId:'bench:'+n,timestamp:time,queryBatch:{index,size:3,instance:'fixture'},
          data:{domain:'name-'+n+'.example',clientIp:'192.0.2.'+(1+n%100),queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
          destination:{lat:47,lng:8,countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index}});
        fixture.renderLiveSnapshot();
        const log=document.getElementById('log'),top=document.getElementById('top');
        const firstLog=log.firstChild,firstTop=top.firstChild;
        const observer=new MutationObserver(()=>{});
        for(const target of [log,top,document.getElementById('legend')])observer.observe(target,{childList:true,subtree:true});
        const times=[];
        for(let n=0;n<100;n++){
          const start=performance.now();
          fixture.renderLiveSnapshot();fixture.renderSidebarStats();fixture.renderLegend();fixture.renderTop();
          times.push(performance.now()-start);
        }
        const mutations=observer.takeRecords();observer.disconnect();times.sort((a,b)=>a-b);
        return {queries:store.records.size,logRows:log.children.length,topRows:top.children.length,medianMs:times[50],p95Ms:times[94],
          domMutations:mutations.length,addedNodes:mutations.reduce((n,m)=>n+m.addedNodes.length,0),removedNodes:mutations.reduce((n,m)=>n+m.removedNodes.length,0),
          logNodePreserved:firstLog===log.firstChild,topNodePreserved:firstTop===top.firstChild};
      });
      assert.equal(measurements.queries,1000);
      assert.equal(measurements.logRows,40);assert.equal(measurements.topRows,8);
      assert.equal(measurements.domMutations,0);
      assert(measurements.logNodePreserved && measurements.topNodePreserved);
      await page.getByRole('button',{name:'Client',exact:true}).click();
      const refreshed=await page.evaluate(()=>{
        const fixture=window.liveFixture;
        fixture.renderLiveSnapshot();
        const log=document.getElementById('log'),legend=document.getElementById('legend');
        const firstLog=log.firstChild,firstLegend=legend.firstChild;
        fixture.renderLiveSnapshot();
        const stable=firstLog===log.firstChild&&firstLegend===legend.firstChild;
        fixture.getStore().accept({queryId:'bench-new',timestamp:new Date().toISOString(),queryBatch:{index:0,size:1,instance:'fixture'},
          data:{domain:'new.example',clientIp:'192.0.2.250',queryType:'A',status:'NOERROR',filtered:false,provenance:'observed',elapsed:'2'},
          destination:{lat:47,lng:8,countryCode:'JP',geoSource:'Fixture',asnSource:'Fixture',asn:64502}});
        fixture.renderLiveSnapshot();
        return {stable,logChanged:firstLog!==log.firstChild,legendChanged:firstLegend!==legend.firstChild,log:log.textContent,total:document.getElementById('s-total').textContent};
      });
      assert(refreshed.stable && refreshed.logChanged && refreshed.legendChanged);
      assert(refreshed.log.includes('new.example'));assert.equal(Number(refreshed.total.replace(/[^0-9]/g,'')),1000);
      console.log('BENCH live sidebar '+JSON.stringify(measurements));
    }
   }else {assert.equal(await page.locator('#live-filters').isVisible(),false);assert.equal(await page.evaluate(()=>Boolean(window.liveFixture.map.getSource('atlas-heatmap'))),false);}
   assert.deepEqual(errors,[]);
   console.log('PASS live filters MapLibre multi-IP enabled='+enabled);
  }finally{await context.close();}
 }
}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
