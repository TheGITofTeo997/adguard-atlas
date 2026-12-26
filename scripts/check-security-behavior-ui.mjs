import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {once} from 'node:events';
import {createAuth} from '../server/auth.js';
import {registerBehaviorRoutes} from '../server/security-behavior-routes.js';

const require=createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT?path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT,'package.json'):import.meta.url);
const {chromium}=require('playwright'),express=require('express'),app=express();
const markup=fs.readFileSync('public/index.html','utf8').match(/<details id="behavior-profile" hidden>[\s\S]*?<\/details>/)[0];
const now=Date.UTC(2026,11,7,9,20),volume={firstMs:now-10*86400000,lastMs:now-300000,
 samples:26,days:[-2,-1,0].map(i=>Math.floor(now/86400000)+i),lastQueries:10,mean:8,
 ruleKey:JSON.stringify({bucketMinutes:5,warmupDays:7,minDays:3,minSamples:24,maxAgeDays:28})};
let at=now,cookie,reads=0,registered=false,malformed=false,stall=false,release,entered;
const revision='a'.repeat(64),writes=[];
const service={
 async inspectProfile(){
  reads++;
  const vector=Array(19).fill(0);
  vector[0]=0.7;vector[1]=0.3;vector[18]=0.5;
  const data={degraded:false,registered,revision:registered?revision:null,sinceMs:registered?now-10*86400000:null,
   lastMs:registered?now-300000:null,slot:9,profile:registered?{last:vector,expected:vector,volume}:null};
  if(stall)await new Promise(resolve=>{release=resolve;entered();});
  if(malformed)data.profile.last[1]=2;
  return {result:data};
 },
 async configureProfile(scope,operation,rev){
  writes.push({scope,operation,rev});
  registered=operation!=='remove';
  return {result:{registered,revision:registered?revision:null}};
 }
};
const auth=createAuth({user:'fixture',password:'synthetic-local',secret:'synthetic-behavior-ui-secret'});
auth.issue({cookie(name,value){cookie={name,value};}},false);
app.get('/fixture',(_req,res)=>res.type('html').send('<!doctype html><html data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><body style="overflow:auto"><aside id="panel" class="glass" style="position:relative;width:min(320px,100%);margin:0 auto;inset:auto">'+markup+'</aside><script type="module">import {initBehavior} from "/security-behavior-ui.js";window.syncBehavior=initBehavior();</script>'));
app.use(express.static(path.resolve('public')));
app.use(auth.require);
registerBehaviorRoutes(app,{runtime:{behaviorEnabled:true,capture:{width:300000,service},canRead:()=>true},
 instance:'fixture',now:()=>at,json:express.json({limit:'2kb',inflate:false})});
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.ATLAS_TEST_BROWSER||undefined,headless:true,
  args:['--disable-background-networking','--no-proxy-server']});
 const context=await browser.newContext({viewport:{width:360,height:800}});
 await context.addCookies([{...cookie,url:origin}]);
 await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const page=await context.newPage(),errors=[];
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin+'/fixture');
 const panel=page.locator('#behavior-profile'),read=page.locator('#behavior-form button'),field=page.locator('[name=address]');
 const wait=text=>page.waitForFunction(text=>document.getElementById('behavior-status').textContent.includes(text),text);
 assert(await panel.isHidden());
 await page.evaluate(()=>window.syncBehavior(true,'fixture'));
 await panel.locator('summary').click();
 assert.equal(reads,0);
 await page.evaluate(()=>document.dispatchEvent(new CustomEvent('atlas-client-selected',{detail:{instance:'fixture',client:'192.0.2.1'}})));
 assert.equal(await field.inputValue(),'192.0.2.1');
 await read.click();await wait('Learning is off');
 await page.locator('#behavior-enroll').click();
 const apply=page.locator('#behavior-apply'),check=page.locator('#behavior-confirm');
 assert(await apply.isDisabled());
 await check.check();
 await apply.click();await wait('Profile enrolled');
 assert.equal(writes.length,1);
 assert.equal(writes[0].scope.id,'192.0.2.1');
 at+=4000;
 await read.click();await wait('Local DNS patterns');
 const summary=page.locator('#behavior-summary');
 assert.match(await summary.innerText(),/70.0%/);
 assert.match(await summary.innerText(),/≈ 5/);
 for(const theme of ['dark','light']){
  await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
  assert(await panel.evaluate(n=>n.scrollWidth<=n.clientWidth));
 }
 await page.locator('#behavior-reset').click();
 await check.check();
 await field.fill('192.0.2.2');
 assert(await apply.isDisabled());
 assert(await summary.evaluate(n=>n.childElementCount===0));
 assert.equal(writes.length,1);
 at+=4000;
 await page.locator('[name=kind]').selectOption('segment');
 await page.locator('[name=segment]').fill('lan');
 await page.locator('[name=generation]').fill('2');
 await read.click();await wait('Local DNS patterns');
 await page.locator('#behavior-remove').click();
 await check.check();await apply.click();await wait('Profile removed');
 assert.deepEqual(writes[1],{scope:{kind:'segment',id:'lan',revision:2},operation:'remove',rev:revision});
 at+=4000;registered=true;malformed=true;
 await read.click();await wait('Could not validate');
 assert(await page.locator('#behavior-actions').isHidden());
 at+=4000;malformed=false;stall=true;
 const started=new Promise(resolve=>entered=resolve);
 await read.click();await started;
 await panel.locator('summary').click();
 release();
 await page.evaluate(()=>window.syncBehavior(false,null));
 assert(await panel.isHidden());
 assert.equal(await field.inputValue(),'');
 assert.deepEqual(errors,[]);
 console.log('PASS DNS behavior UI: hidden opt-in, manual reads, checked enrollment, IP switch, segment removal, malformed data, cancellation, narrow dark/light');
}finally{
 release?.();
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
}
