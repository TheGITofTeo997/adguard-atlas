import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { AnalyticsStore } from '../server/analytics-store.js';
import { createAuth } from '../server/auth.js';
import { createNetworkHistoryService } from '../server/network-history-service.js';
import { canonicalNetworkQuery } from '../server/network-history-data.js';
import { registerNetworkHistoryRoutes } from '../server/network-history-routes.js';
import { registerGeographyRoutes } from '../server/geography-routes.js';
import { createGeographyDetail } from '../server/geography-detail.js';
import { registerGeographyDetailRoutes } from '../server/geography-detail-routes.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-countries-ui-')),H=3600000;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 for(const enabled of [false,true]){
  const dir=path.join(root,String(enabled));fs.mkdirSync(dir);let at=Date.UTC(2026,11,13,12,15),reads=0,pressure=false;
  const file=path.join(dir,'network-history.sqlite'),hour=Math.floor(at/H)-1;
  const store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));
  const answers=['1.1.1.1','8.8.8.8','9.9.9.9'];
  store.commitPage('fixture',[{timestamp:new Date(at-1000),timestampRaw:new Date(at-1000).toISOString(),client:'192.0.2.1',domain:'fixture.example',type:'A',status:'NOERROR',filtered:false,answer:answers}],{newScan:true,scan:null});
  store.complete(1,answers.map((ip,index)=>({ip,destination:{countryCode:index===2?'JP':'FR',geoSource:'Fixture',asnSource:'Fixture',asn:64500+index}})));
  store.db.prepare('INSERT INTO country_rollups VALUES(?,?,?,?)').run(Math.floor(at/60000)-1,'fixture','Legacy country',99);
  const service=createNetworkHistoryService({file,instance:'fixture',enabled,geographyEnabled:enabled,mode:'continuous',available:()=>true,now:()=>at});
  const pattern=canonicalNetworkQuery({instance:'fixture',client:'private',domain:'private.example',recordType:'A',status:'NOERROR',filtered:false,
   destinations:answers.map((ip,index)=>({ip,provenance:'observed',countryCode:index===2?'JP':'FR',geoSource:'Fixture',geoVersion:'v1',asn:64500+index}))});
  const unknown=canonicalNetworkQuery({instance:'fixture',client:'private',domain:'unknown.example',recordType:'A',status:'NXDOMAIN',filtered:false,destinations:[]});
  if(enabled){await service.writeHour(hour-24,[{pattern,count:2}]);await service.writeHour(hour,[{pattern,count:3},{pattern:unknown,count:1}]);}
  const capture=enabled?{service:{stats:service.stats,countries(...args){reads++;return service.countries(...args);},rank:service.rank,heatmap:service.heatmap}}:null;
  const detail=createGeographyDetail({file:path.join(dir,'analytics.sqlite'),enabled:true,mode:'continuous',available:()=>true,now:()=>at});
  const auth=createAuth({user:'fixture',password:'synthetic-only',secret:'synthetic-country-session'});let cookie;auth.issue({cookie(name,value){cookie={name,value};}},false);
  const app=express(),requests=[];
  app.get('/fixture',(_req,res)=>res.type('html').send(fs.readFileSync('public/index.html','utf8').replace('id="loading" class="loading"','id="loading" class="loading" hidden').replace('<script type="module" src="/app.js"></script>',
   `<script type="module">import {initCountryAnalytics} from '/country-analytics-ui.js';import {initNetworkCountries} from '/network-countries-ui.js';import {initCountryInspector} from '/country-inspector-ui.js';const sync=initNetworkCountries(),inspector=initCountryInspector();initCountryAnalytics((a,b,c,d,e,network)=>{sync(network);inspector(c);});</script>`)));
  app.use(express.static(path.resolve('public')));app.use(auth.require);app.use((req,_res,next)=>{if(req.path.startsWith('/api/v1/geography/'))requests.push(req.method+' '+req.originalUrl);next();});
  const analytics={state:id=>store.state(id),networkHistory:capture,inspectorEnabled:true,db:{prepare(sql){assert.doesNotMatch(sql,/dns_events|dns_answers/);return store.db.prepare(sql);}}};
  registerGeographyRoutes(app,{enabled:true,analyticsStore:analytics,instance:'fixture'});
  registerNetworkHistoryRoutes(app,{capture,instance:'fixture',json:express.json({limit:'24kb'}),now:()=>at,canRead:()=>!pressure});
  registerGeographyDetailRoutes(app,{service:detail,instance:'fixture',now:()=>at});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port,endpoint=origin+'/api/v1/geography/networks';
  const context=await browser.newContext({viewport:{width:390,height:844}});
  try{
   assert.equal((await fetch(endpoint,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:'{"view":"countries"}'})).status,401);
   await context.addCookies([{...cookie,url:origin}]);const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   const discovery=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/geography/countries'));await page.goto(origin+'/fixture');await discovery;
   assert.deepEqual(requests,['HEAD /api/v1/geography/countries']);assert.equal(reads,0);
   const panel=page.locator('#country-analytics'),choice=page.locator('#country-observed-source'),target=page.locator('#country-observed-results'),status=page.locator('#country-observed-status');
   await panel.locator(':scope > summary').click();await page.locator('#country-analytics-results').getByText(/Legacy country/).waitFor();
   if(!enabled){assert(await page.locator('#country-source-control').isHidden());assert(!fs.existsSync(file));}
   else{
    const requestCount=requests.length;await choice.check();assert.equal(requests.length,requestCount);assert.equal(reads,0);
    let response=page.waitForResponse(endpoint);await page.locator('#country-observed-read').click();let data=await(await response).json();
    assert.equal(data.current.distinctCountries,2);assert.equal(data.current.countryHits,6);assert.equal(data.current.unknownRate,.25);assert.equal(data.previous.countryHits,4);
    await target.getByText('France (FR)',{exact:true}).waitFor();assert.match(await target.innerText(),/unknown rate 25%/);assert.match(await target.innerText(),/change \+1 hits/);
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('atlas-inspect-filters',{detail:{fromMs:1000,toMs:31000,country:'JP',domain:'stale.example',excludeLocal:true}})));
    const before=requests.length;await target.getByRole('button',{name:'France (FR)',exact:true}).click();assert.equal(requests.length,before);
    assert.equal(await page.locator('#inspector-form [name=country]').inputValue(),'FR');assert.equal(await page.locator('#inspector-form [name=seconds]').inputValue(),'30');assert.equal(await page.locator('#inspector-form [name=domain]').inputValue(),'');
    assert.match(await page.locator('#inspector-status').innerText(),/latest 30 seconds.*historical ranking interval is not queried/);
    const inspect=page.waitForResponse(r=>r.url().includes('/geography/detail?'));await page.locator('#inspector-form').getByRole('button',{name:'Apply filters'}).click();const inspected=await inspect;
    assert.equal(inspected.status(),200,await inspected.text()+' '+inspected.url());assert.equal((await inspected.json()).matchedQueries,1);const url=new URL(inspected.url());assert.equal(url.searchParams.get('seconds'),'30');assert.equal(url.searchParams.get('fromMs'),null);assert.equal(url.searchParams.get('domain'),null);
    await choice.uncheck();await page.locator('#country-analytics-results').getByText(/Legacy country/).waitFor();assert.equal(reads,1);
    await choice.check();await page.locator('#country-window').selectOption('7d');assert.equal(reads,1);
    async function advance(){at+=61000;await page.evaluate(()=>{const now=Date.now();Date.now=()=>now+61000;});}
    await advance();response=page.waitForResponse(endpoint);await page.locator('#country-observed-read').click();data=await(await response).json();assert.equal(data.previous,null);assert.equal(data.previousUnavailableReason,'outside-network-retention');
    await page.waitForFunction(()=>document.querySelector('#country-observed-results').textContent.includes('outside the seven-day network retention'));
    assert.equal((await context.request.post(endpoint,{data:{view:'heatmap'}})).status(),429);assert.equal(reads,2);
    await advance();pressure=true;response=page.waitForResponse(endpoint);await page.locator('#country-observed-read').click();assert.equal((await response).status(),503);await page.waitForFunction(()=>document.querySelector('#country-observed-status').textContent.includes('network-history-deferred'));assert.equal(reads,2);assert.equal(await target.locator('li').count(),0);
    await advance();pressure=false;await service.markPending(hour-24);await page.locator('#country-window').selectOption('24h');response=page.waitForResponse(endpoint);await page.locator('#country-observed-read').click();assert.equal((await response).status(),503);await page.waitForFunction(()=>document.querySelector('#country-observed-status').textContent.includes('pending-write'));
    assert.equal(await target.locator('li').count(),0);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(requests.filter(r=>r.startsWith('GET /api/v1/geography/countries')).length,1);
   }
   assert.deepEqual(errors,[]);console.log('PASS observed countries real auth/SQLite/worker + legacy source and bounded Inspector enabled='+enabled);
  }finally{await context.close();await new Promise(r=>server.close(r));await detail.close();await service.close();store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
 }
}finally{if(browser)await browser.close();fs.rmdirSync(root);}
