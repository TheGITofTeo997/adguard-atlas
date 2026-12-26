import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../server/analytics-store.js';
import { createAuth } from '../server/auth.js';
import { registerGeographyRoutes } from '../server/geography-routes.js';
import { createGeographicHistory, registerGeographicHistoryRoutes } from '../server/geography-history.js';
const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const express=require('express'),{chromium}=require('playwright');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-history-')),file=path.join(dir,'analytics.sqlite');
const store=new AnalyticsStore(file),at=(Math.floor(Date.now()/60000)-10)*60000;
const entry={timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain:'fixture.example',type:'A',status:'NOERROR',filtered:false,answer:['1.1.1.1','8.8.8.8','9.9.9.9']};
store.commitPage('fixture',[entry,{...entry,domain:'blocked.example',filtered:true}],{newScan:true,scan:null,gaps:[{from:at,to:at+60000}]});
const lookups=entry.answer.map((ip,index)=>({ip,destination:{country:index===2?'Japan':'France',countryCode:index===2?'JP':'FR',geoSource:'Fixture'}}));
store.complete(1,lookups);store.complete(2,lookups);assert.equal(store.pendingEvents,0);
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,args:['--disable-background-networking','--no-proxy-server']});
 for(const enabled of [false,true]){
  let pressure=false,reads=0;const requests=[];
  const observed={db:{prepare(sql){assert.doesNotMatch(sql,/dns_events|dns_answers/);const stmt=store.db.prepare(sql);return{all(p){reads++;return stmt.all(p);}};}},state:id=>store.state(id)};
  const auth=createAuth({user:'fixture',password:'fixture-only',secret:'synthetic-local-session'});let cookie;
  auth.issue({cookie(name,value){cookie={name,value};}},false);
  const app=express();
  app.get('/fixture',(_req,res)=>{
   const html=fs.readFileSync('public/index.html','utf8').replace('id="loading" class="loading"','id="loading" class="loading" hidden')
    .replace('<script type="module" src="/app.js"></script>',`<script type="module">import {initCountryAnalytics} from '/country-analytics-ui.js';import {initGeographicHistory} from '/geography-history-ui.js';const sync=initGeographicHistory();initCountryAnalytics(enabled=>sync(enabled));</script>`);
   res.type('html').send(html);
  });
  app.use(express.static(path.resolve('public')));app.use(auth.require);
  app.use((req,_res,next)=>{if(req.path.startsWith('/api/v1/geography/'))requests.push(req.method+' '+req.originalUrl);next();});
  registerGeographyRoutes(app,{enabled,analyticsStore:observed,instance:'fixture'});
  registerGeographicHistoryRoutes(app,{enabled,analyticsStore:observed,instance:'fixture',canRead:()=>!pressure});
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,endpoint=origin+'/api/v1/geography/history';
  const context=await browser.newContext({viewport:{width:390,height:844}});
  try{
   for(const method of ['GET','HEAD'])assert.equal((await fetch(endpoint,{method,headers:{Accept:'application/json'}})).status,401);
   assert.equal(reads,0);await context.addCookies([{...cookie,url:origin}]);
   assert.equal((await context.request.head(endpoint)).status(),enabled?204:404);assert.equal(reads,0);requests.length=0;
   const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
   const discovery=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/geography/countries'));
   await page.goto(origin+'/fixture');await discovery;
   const panel=page.locator('#history-analytics'),results=page.locator('#history-analytics-results'),status=page.locator('#history-analytics-status');
   if(!enabled){assert(await panel.isHidden());assert.equal(reads,0);assert.equal((await context.request.get(endpoint)).status(),404);}
   else{
    await panel.waitFor({state:'visible'});assert.equal(reads,0);assert.deepEqual(requests,['HEAD /api/v1/geography/countries']);
    const response=page.waitForResponse(endpoint+'?window=24h');await panel.locator(':scope > summary').click();
    const data=await(await response).json();assert.deepEqual(data.countries,[{country:'France',hits:1},{country:'Japan',hits:1}]);
    assert.equal(data.points.reduce((n,p)=>n+p.queries,0),2);assert.equal(data.points.reduce((n,p)=>n+p.blocked,0),1);
    assert.equal(data.points.reduce((n,p)=>n+p.countryHits,0),2);assert.equal(data.coverage,'gapped');
    await results.locator('svg').waitFor();assert.equal(await results.locator('tbody tr').count(),24);
    const before=requests.length;await results.getByLabel('History country series').selectOption('France');
    assert.match(await results.locator('svg').getAttribute('aria-label'),/France.*Maximum 1/);
    await panel.getByRole('button',{name:'Refresh history'}).click();assert.match(await status.innerText(),/Try refreshing again/);
    await page.waitForTimeout(100);assert.equal(requests.length,before);
    const week=page.waitForResponse(endpoint+'?window=7d');await page.locator('#history-window').selectOption('7d');
    assert.equal((await week).status(),200);await page.waitForFunction(()=>document.querySelectorAll('#history-analytics-results tbody tr').length===28);
    assert.match(await results.innerText(),/Unknown geography is unavailable/);
    await results.getByText('Bucket values and coverage',{exact:true}).click();
    assert(await page.evaluate(()=>document.getElementById('panel').scrollWidth<=document.getElementById('panel').clientWidth));
    await page.evaluate(()=>document.documentElement.dataset.theme='light');assert(await results.isVisible());
    for(const query of ['?country=FR','?window=365d','?window=7d&client=x','?window=24h&window=7d'])assert.equal((await context.request.get(endpoint+query)).status(),400);
    // A concurrent WAL writer never exposes its uncommitted increment to the summary.
    const writer=new DatabaseSync(file);writer.exec('PRAGMA busy_timeout=0;BEGIN IMMEDIATE');
    try{writer.prepare('UPDATE country_rollups SET hits=hits+1000 WHERE country=?').run('France');
     const priorReads=reads;const fresh=createGeographicHistory({analyticsStore:observed,instance:'fixture'})('24h');assert.equal(reads,priorReads+1);assert.equal(fresh.countries[0].hits,1);
     const snapshot=await(await context.request.get(endpoint+'?window=24h')).json();assert.equal(snapshot.countries[0].hits,1);
    }finally{writer.exec('ROLLBACK');writer.close();}
    pressure=true;const deferred=await context.request.get(endpoint);assert.equal(deferred.status(),503);assert.equal((await deferred.json()).error,'geography-history-deferred');pressure=false;
    // Explicit refusal is visible and does not render a partial chart.
    await page.route('**/api/v1/geography/history?*',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'geography-history-budget'})}));
    const reload=page.waitForResponse(r=>r.request().method()==='HEAD'&&r.url().endsWith('/geography/countries'));await page.reload();await reload;
    await panel.waitFor({state:'visible'});await panel.locator(':scope > summary').click();await status.getByText('History exceeds', {exact:false}).waitFor();
    assert.equal(await results.locator('svg').count(),0);
   }
   assert.deepEqual(errors,[]);console.log('PASS real auth/SQLite history + lazy UI, bounded scope enabled='+enabled);
  }finally{await context.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }
}finally{await browser?.close();store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
