import { normalizeSegmentAssignment } from '../public/network-segment-live.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { chromium } from 'playwright';
import { DatabaseSync } from 'node:sqlite';
import { unbase32 } from '../server/totp.js';

const geography = process.env.ATLAS_TEST_GEOGRAPHY === 'true';
const continentsFlag = process.env.ATLAS_TEST_CONTINENTS === 'true';
const continents = geography && continentsFlag;
const nonIpFixture = process.env.ATLAS_TEST_NON_IP === 'true';
const securityCore = process.env.ATLAS_TEST_SECURITY_CORE === 'true';
const scopedFirstSeen = process.env.ATLAS_TEST_SECURITY_FIRST_SEEN === 'true';
const endpoint = '/api/v1/geography/continents';
const countries = '/api/v1/geography/countries';
const root = path.resolve('work-e2e');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'run-'));
// Exercise a real server startup upgrade from the frozen previous release.
const legacy = new DatabaseSync(path.join(dir, 'analytics.sqlite'));
legacy.exec(fs.readFileSync('tests/fixtures/analytics-v2.sql', 'utf8'));
legacy.close();
const fixture = name => path.resolve('tests/fixtures/mmdb', name);
const upstream = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/control/querylog')) {
    const event = time => ({ time, client: '192.168.1.2', client_info:{name:'Synthetic AdGuard client'}, status: 'NOERROR', elapsedMs: '5',
      reason: 'NotFilteredWhiteList', rules: [{ text: '@@||fixture.example^' }], upstream: 'fixture-upstream',
      question: { name: 'fixture.example', type: 'A' }, answer: [160, 161, 162].map(last => ({ type: 'A', value: `81.2.69.${last}` })) });
    const data = [event(new Date().toISOString()), event(new Date(Date.now() - 3 * 86400000).toISOString())];
    if(nonIpFixture)data.push({...event(new Date().toISOString()),client:'unsupported-source.fixture'});
    res.end(JSON.stringify({data, oldest: ''}));
  } else res.end(JSON.stringify({ num_dns_queries: 1000, top_queried_domains: [], top_clients: [] }));
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
const reservation = http.createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const url = `http://127.0.0.1:${port}`;
const launchOptions = {
  cwd: process.cwd(), windowsHide: true,
  env: { ...process.env, NODE_ENV: 'development', PORT: String(port), DATA_DIR: dir,
    ADGUARD_URL: `http://127.0.0.1:${upstream.address().port}`, ADGUARD_USERNAME: 'fixture', ADGUARD_PASSWORD: 'fixture',
    DASHBOARD_USER: 'admin', DASHBOARD_PASSWORD: 'fixture-password', SESSION_SECRET: '',
    COOKIE_SECURE: 'false', ATLAS_COLLECTION_MODE: 'continuous', ATLAS_GEOIP_MODE: 'local',
    GEOIP_CITY_DB: fixture('GeoIP2-City-Test.mmdb'), GEOIP_ASN_DB: '', GEOIP_COUNTRY_DB: '',
    ATLAS_INFER_DNS_ANSWERS: 'false', ATLAS_GEOGRAPHY_ENABLED: String(geography),
    ATLAS_SECURITY_CORE_ENABLED: String(securityCore), ATLAS_SECURITY_FIRST_SEEN_ENABLED:String(scopedFirstSeen), ATLAS_CONTINENTS_ENABLED: String(continentsFlag), ATLAS_DEBUG_DNS: 'false', HOMEPAGE_API_TOKEN: 'fixture-widget-token' }
};
let child;
let logs = '';
function startAtlas() {
  child = spawn(process.execPath, ['server/index.js'], launchOptions);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-12000); });
}
startAtlas();
let browser;
function totp(secret, offset = 0) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const hash = createHmac('sha1', unbase32(secret)).update(buffer).digest();
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Atlas exited during startup\n${logs}`);
    try { ready = (await fetch(url + '/health')).ok; } catch { /* startup */ }
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(ready, logs);
  for(const method of ['GET','POST'])assert.equal((await fetch(url+'/api/v1/security/alerts',{method,headers:{Accept:'application/json'}})).status,401);
  assert.equal((await fetch(url+'/api/v1/network/segment-history',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:'{}'})).status,401);
  for (const method of ['GET', 'HEAD']) {
    const anonymous = await fetch(url + endpoint, { method, headers: { Accept: 'application/json' } });
    assert.equal(anonymous.status, 401);
  }
  browser = await chromium.launch({ executablePath: process.env.ATLAS_TEST_BROWSER || undefined, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // Keep browser QA offline. Only the synthetic basemap style is substituted.
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin === url) return route.continue();
    if (target.pathname.endsWith('style.json')) return route.fulfill({ json: {
      version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#18232b' } }]
    } });
    return route.abort();
  });
  const page = await context.newPage();
  const geoRequests = [];
  const segmentHistoryRequests=[];
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.pathname.startsWith('/api/v1/geography/')) geoRequests.push(request.method() + ' ' + target.pathname + target.search);
    if(target.pathname==='/api/v1/network/segment-history')segmentHistoryRequests.push(request.method());
  });
  const queryIds = new Set();
  let notifyFirstQuery;
  const firstQuery = new Promise(resolve => { notifyFirstQuery = resolve; });
  page.on('websocket', socket => socket.on('framereceived', event => {
    const message = JSON.parse(event.payload.toString());
    if (message.type === 'dns_query') {
      assert.equal(message.data.filtered, false);
      assert.equal(message.data.filteringCategory, 'allowlisted');
      assert.equal(message.data.filteringKnown, true);
      assert.deepEqual(message.data.upstreamTiming, { source: 'estimated', method: 'legacy-ratio-0.85' });
      const segmentExpected=geography&&process.env.ATLAS_LIVE_FILTERS_ENABLED==='true'&&process.env.ATLAS_SEGMENTS_ENABLED==='true';
      if(segmentExpected){assert(normalizeSegmentAssignment(message.segmentAssignment));assert.equal(message.segmentAssignment.scope,'prepared-observed-source');}
      else assert.equal(Object.hasOwn(message,'segmentAssignment'),false);
      queryIds.add(message.queryId);
      notifyFirstQuery();
    }
  }));
  const screenshot = async name => {
    if (process.env.ATLAS_E2E_SCREENSHOTS === 'true') await page.screenshot({
      path: path.join(root, name), animations: 'disabled', timeout: 60000
    });
  };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForURL('**/login/');
  const size = await page.locator('input[name=remember]').boundingBox();
  assert(size.width <= 16 && size.height <= 16);
  await screenshot('login.png');
  const login = async () => {
    await page.locator('input[name=username]').fill('admin');
    await page.locator('input[name=password]').fill('fixture-password');
    await page.locator('input[name=remember]').check();
    await page.locator('button[type=submit]').click();
  };
  await login();
  await page.waitForURL(url + '/');
  await page.locator('#loading').waitFor({ state: 'hidden', timeout: 15000 });
  let firstTimeout;
  try {
    await Promise.race([firstQuery, new Promise((resolve, reject) => {
      firstTimeout = setTimeout(() => reject(new Error('No live query received')), 12000);
    })]);
  } finally { clearTimeout(firstTimeout); }
  // Several queries can arrive in one upstream page. Observe the current set rather than
  // freezing its size after the first frame while the rest of that same batch is arriving.
  const liveDeadline=Date.now()+10000;let liveState,liveExpected;
  do{
    liveExpected=queryIds.size;
    liveState=await page.evaluate(()=>({total:Number(document.getElementById('s-total').textContent.replace(/\D/g,'')),rows:document.querySelectorAll('#log .log-row').length}));
    if(liveExpected>0&&liveExpected===queryIds.size&&liveState.total===liveExpected&&liveState.rows===liveExpected)break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }while(Date.now()<liveDeadline);
  assert(liveExpected>0);assert.equal(queryIds.size,liveExpected);assert.deepEqual(liveState,{total:liveExpected,rows:liveExpected});
  await page.locator('#security-alert-center > summary').click();
  await page.waitForFunction(active=>active?['awaiting-source','learning','observed','gapped','degraded'].includes(document.querySelector('#alert-state').dataset.state):document.querySelector('#alert-state').dataset.state==='inactive',securityCore);
  assert.equal(await page.locator('#alert-controls').isHidden(),!securityCore);
  if(securityCore){const recoveryResponse=page.waitForResponse(r=>r.url()===url+'/api/v1/security/alerts'&&r.request().method()==='POST'&&r.request().postDataJSON().view==='recovery');await page.locator('#alert-recovery-read').click();const response=await recoveryResponse;assert([200,503].includes(response.status()));if(response.status()===200){const data=await response.json();assert.equal(data.result.version,1);assert(data.result.items.length<=2);assert.equal(data.result.automatic,false);}await page.waitForFunction(()=>!document.querySelector('#alert-recovery-read').disabled);}
  await page.locator('#security-alert-center > summary').click();
  assert.deepEqual(geoRequests, ['HEAD ' + countries]);
  const networkExpected=geography&&process.env.ATLAS_NETWORK_HISTORY_ENABLED==='true';
  const networkSystem=(await(await context.request.get(url+'/api/v1/system')).json());
  const clientHistoryExpected=process.env.ATLAS_CLIENT_HISTORY_ENABLED==='true';
  assert.equal(networkSystem.clientHistory!==null,clientHistoryExpected);
  const namesExpected=clientHistoryExpected&&process.env.ATLAS_CLIENT_NAMES_ENABLED==='true';assert.equal(networkSystem.clientNames!==null,namesExpected);
  assert.equal((await fetch(url+'/api/v1/network/client-metadata',{headers:{Accept:'application/json'}})).status,401);
  assert.equal((await fetch(url+'/api/v1/network/client-sources',{headers:{Accept:'application/json'}})).status,401);
  assert.equal(await page.locator('#client-history').isVisible(),clientHistoryExpected);
  let savedClientQueries=null;
  function clientQueries(){const reader=new DatabaseSync(path.join(dir,'client-history.sqlite'),{readOnly:true});try{
   assert.equal(reader.prepare('PRAGMA user_version').get().user_version,1);
   let queries=0;for(const row of reader.prepare('SELECT client,payload FROM client_hours').all()){
    assert.equal(row.client,'192.168.1.2');const data=JSON.parse(row.payload);assert(data.recent.length>0&&data.recent.length<=8);
    for(const item of data.patterns){queries+=item.count;assert.equal(item.pattern.client,row.client);assert.equal(item.pattern.domain,'fixture.example');assert.equal(item.pattern.network.client,null);assert.equal(item.pattern.network.domain,null);assert(item.pattern.network.destinations.every(d=>!Object.hasOwn(d,'ip')));if(process.env.ATLAS_SEGMENTS_ENABLED!=='true')assert.equal(item.pattern.assignment,null);}
   }if(nonIpFixture&&queries>0){assert(reader.prepare('SELECT count(*) n FROM hours WHERE (gap&2)!=0').get().n>0);assert.equal(reader.prepare("SELECT count(*) n FROM clients WHERE client='unsupported-source.fixture'").get().n,0);}return queries;
  }finally{reader.close();}}
  if(clientHistoryExpected){const deadline=Date.now()+70000;
   while(Date.now()<deadline){try{savedClientQueries=clientQueries();}catch(error){if(!/open database|locked|no such table/.test(error.message))throw error;}if(savedClientQueries>0)break;await new Promise(r=>setTimeout(r,500));}
   assert(savedClientQueries>0,'Client history persists live observations on the existing timer without any profile read');
   if(namesExpected){const deadline=Date.now()+70000;let name=null;while(Date.now()<deadline){const settings=JSON.parse(fs.readFileSync(path.join(dir,'atlas.json'),'utf8'));name=settings.clientMetadataNames?.entries.find(e=>e.client==='192.168.1.2');if(name)break;await new Promise(r=>setTimeout(r,500));}assert.equal(name?.name,'Synthetic AdGuard client');assert.equal(name.source,'adguard-querylog');}
  }else assert.equal(fs.existsSync(path.join(dir,'client-history.sqlite')),false);
  if(clientHistoryExpected){
   await page.locator('#client-history > summary').click();
   const deadline=Date.now()+15000;let admitted=false;
   while(Date.now()<deadline){const s=await(await context.request.get(url+'/api/v1/system')).json();if(!s.collector.pendingEvents&&!s.collector.enrichmentInFlight&&s.collector.bufferedEvents<=250&&!s.clientHistory.queued&&!s.clientHistory.worker.inFlight&&!s.clientHistory.worker.queued){admitted=true;break;}await new Promise(r=>setTimeout(r,100));}assert(admitted,'Client read admission while synthetic feed stays active');
   let response=page.waitForResponse(url+'/api/v1/network/clients');await page.locator('#client-history-load').click();let reply=await response;assert.equal(reply.status(),200,await reply.text());await page.locator('#client-history-directory button').first().waitFor();await page.locator('#client-history-directory button').first().click();
   response=page.waitForResponse(url+'/api/v1/network/clients');await page.locator('#client-history-form > button').click();reply=await response;const profile=await reply.json();assert.equal(reply.status(),200,JSON.stringify(profile));assert.equal(profile.client,'192.168.1.2');assert.equal(profile.coverage.upstreamComplete,false);assert.equal(profile.coverage.sourceCoverage.scope,'canonical-observed-ip-only');if(nonIpFixture&&profile.recent.openHourIncluded)assert(profile.recent.sourceCoverage.exclusionHours.length>0);await page.locator('#client-history-results section').first().waitFor();assert.match(await page.locator('#client-history-results').innerText(),/Excluded query count: N\/D/);assert.match(await page.locator('#client-history-status').innerText(),/observed queries/);
   await page.locator('#client-metadata-editor > summary').click();await page.locator('#client-metadata-form [name=alias]').fill('Synthetic workstation');await page.locator('#client-metadata-form [name=icon]').selectOption('computer');
   const saved=page.waitForResponse(url+'/api/v1/network/client-metadata');await page.locator('#client-metadata-form button').click();assert.equal((await saved).status(),200);await page.waitForFunction(()=>document.querySelector('#client-metadata-status').textContent.includes('saved'));assert.match(await page.locator('#client-profile-title').textContent(),/Synthetic workstation/);assert.match(await page.locator('#client-profile-source').textContent(),/unknown/);await page.locator('#client-source-editor > summary').click();await page.locator('#client-source-form [name=kind]').selectOption('firewall');const sourceSaved=page.waitForResponse(url+'/api/v1/network/client-sources');await page.locator('#client-source-form button').click();assert.equal((await sourceSaved).status(),200);await page.waitForFunction(()=>document.querySelector('#client-source-status').textContent.includes('Declaration saved'));assert.match(await page.locator('#client-profile-source').textContent(),/firewall.*manually configured/);assert.match(await page.locator('#client-profile-title').textContent(),/Synthetic workstation/);await page.locator('#client-history > summary').click();
  }else {assert.equal((await context.request.post(url+'/api/v1/network/clients',{data:{view:'directory'}})).status(),404);assert.equal((await context.request.get(url+'/api/v1/network/client-metadata')).status(),404);assert.equal((await context.request.get(url+'/api/v1/network/client-sources')).status(),404);}
  assert.equal(networkSystem.networkHistory!==null,networkExpected);
  let savedNetworkHits=null;
  if(networkExpected){
    const deadline=Date.now()+70000;
    while(Date.now()<deadline){
      try{const reader=new DatabaseSync(path.join(dir,'network-history.sqlite'),{readOnly:true});
       try{savedNetworkHits=reader.prepare('SELECT coalesce(sum(hits),0) n FROM hour_counts').get().n;
        if(savedNetworkHits>0){const value=JSON.parse(reader.prepare('SELECT key FROM patterns LIMIT 1').get().key);assert.equal(value.client,null);assert.equal(value.domain,null);assert(value.destinations.every(d=>d.ip===undefined));}
       }finally{reader.close();}
      }catch(error){if(!/open database|locked|no such table/.test(error.message))throw error;}
      if(savedNetworkHits>0)break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert(savedNetworkHits>0,'Network live observations must reach periodic persistence');
  }else assert.equal(fs.existsSync(path.join(dir,'network-history.sqlite')),false);
  const segmentsExpected=process.env.ATLAS_SEGMENTS_ENABLED==='true';
  const segmentHistoryExpected=geography&&segmentsExpected&&process.env.ATLAS_SEGMENT_HISTORY_ENABLED==='true';
  assert.equal(networkSystem.segmentHistory!==null,segmentHistoryExpected);
  let savedSegmentQueries=null;
  function segmentQueries(){const reader=new DatabaseSync(path.join(dir,'segment-history.sqlite'),{readOnly:true});try{
   assert.equal(reader.prepare('PRAGMA user_version').get().user_version,3);
   const rows=reader.prepare('SELECT payload,receipts FROM hours WHERE payload IS NOT NULL').all();let queries=0;
   for(const row of rows){const data=JSON.parse(row.payload);assert(row.receipts!==null);for(const item of data){queries+=item.count;assert(item.pattern.assignment);assert.equal(item.pattern.network.client,null);assert.equal(item.pattern.network.domain,null);assert(item.pattern.network.destinations.every(d=>!Object.hasOwn(d,'ip')));}}
   return queries;
  }finally{reader.close();}}
  if(segmentHistoryExpected){
   const deadline=Date.now()+70000;
   while(Date.now()<deadline){try{savedSegmentQueries=segmentQueries();}catch(error){if(!/open database|locked|no such table/.test(error.message))throw error;}if(savedSegmentQueries>0)break;await new Promise(r=>setTimeout(r,500));}
   assert(savedSegmentQueries>0,'Segment history must persist new live observations without a dashboard request');
  }else assert.equal(fs.existsSync(path.join(dir,'segment-history.sqlite')),false);
  assert.equal(await page.locator('#segment-history').isVisible(),segmentHistoryExpected);
  assert.deepEqual(segmentHistoryRequests,[]);
  if(segmentHistoryExpected){
   await page.locator('#segment-history > summary').click();assert.deepEqual(segmentHistoryRequests,[]);
   let admitted=false;const readDeadline=Date.now()+15000;
   while(Date.now()<readDeadline){const s=await(await context.request.get(url+'/api/v1/system')).json();if(s.collector.bufferedEvents>0&&s.collector.bufferedEvents<=250&&s.collector.bufferedBytes<=262144&&!s.collector.pendingEvents&&!s.collector.enrichmentInFlight&&!s.segmentHistory.pending&&!s.segmentHistory.queued&&!s.segmentHistory.worker.inFlight&&!s.segmentHistory.worker.queued){admitted=true;break;}await new Promise(r=>setTimeout(r,100));}assert(admitted,'Normal bounded pre-flush buffer must allow an analytics read while the feed stays active');
   const reply=page.waitForResponse(url+'/api/v1/network/segment-history');await page.locator('#segment-history-form button').click();const response=await reply;const data=await response.json();assert.equal(response.status(),200,JSON.stringify(data));assert.equal(data.currentHourExcluded,true);assert.equal(data.upstreamComplete,false);await page.locator('#segment-history-status').getByText(/observed queries/).waitFor();await page.locator('#segment-history > summary').click();
  }else assert.equal((await context.request.post(url+'/api/v1/network/segment-history',{data:{}})).status(),404);
  assert.equal(await page.locator('#network-segments').isVisible(),segmentsExpected);
  const dashboardExpected=segmentsExpected&&geography&&process.env.ATLAS_LIVE_FILTERS_ENABLED==='true';
  assert.equal(await page.locator('#segment-dashboard').isVisible(),dashboardExpected);
  if(dashboardExpected){await page.locator('#segment-dashboard > summary').click();await page.locator('#segment-dashboard-status').getByText(/queries.*coverage partial/).waitFor();assert.match(await page.locator('#segment-dashboard-results').innerText(),/Use Segment history for closed periods/);await page.locator('#segment-dashboard > summary').click();}
  if(segmentsExpected){
    const loaded=page.waitForResponse(url+'/api/v1/network/segments');
    await page.locator('#network-segments > summary').click();assert.equal((await loaded).status(),200);
    await page.locator('#network-segment-status').getByText(/Revision 0/).waitFor();
    const saved=await context.request.post(url+'/api/v1/network/segments',{data:{revision:0,segment:{id:'fixture',name:'Synthetic segment',cidrs:['192.0.2.0/24']}}});
    assert.equal(saved.status(),200);await page.locator('#network-segments > summary').click();
  }else assert.equal((await context.request.get(url+'/api/v1/network/segments')).status(),404);
  const firstSeenExpected=geography&&process.env.ATLAS_FIRST_SEEN_ENABLED==='true';
  assert.equal((await context.request.head(url+'/api/v1/geography/first-seen')).status(),firstSeenExpected?204:404);
  assert.equal(await page.locator('#country-first-seen').isVisible(),firstSeenExpected);
  const inspectorExpected=geography && process.env.ATLAS_INSPECTOR_ENABLED === 'true';
  assert.equal((await context.request.head(url + '/api/v1/geography/detail')).status(), inspectorExpected ? 204 : 404);
  assert.equal(await page.locator('#country-inspector').isVisible(), inspectorExpected);
  assert.equal((await context.request.head(url+'/api/v1/geography/history')).status(),geography?204:404);
  assert.equal(await page.locator('#history-analytics').isVisible(),geography);
  const continentPanel = page.locator('#continent-analytics');
  const countryPanel = page.locator('#country-analytics');
  assert.equal(await continentPanel.isVisible(), continents);
  assert.equal(await countryPanel.isVisible(), geography);
  assert.equal((await context.request.head(url + endpoint)).status(), continents ? 204 : 404);
  assert.equal(fs.existsSync(path.join(dir, 'continents.sqlite')), continents);
  if (!continents) {
    assert.equal((await context.request.get(url + endpoint)).status(), 404);
  } else {
    assert.equal((await context.request.get(url + endpoint + '?window=1h')).status(), 400);
    // Let a real live page (after bootstrap) close its UTC minute, without seeding either rollup.
    await page.waitForFunction(() => Number(document.getElementById('s-total').textContent) >= 2);
    await new Promise(resolve => setTimeout(resolve, 61_000 - Date.now() % 60_000));
    assert.deepEqual(geoRequests, ['HEAD ' + countries]);
    const result = page.locator('#continent-analytics-results');
    const open = page.waitForResponse(url + endpoint + '?window=24h');
    await continentPanel.locator(':scope > summary').click();
    const response = await open;
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'no-store');
    const data = await response.json();
    assert.equal(data.coverage, 'partial');
    assert(data.totalHits > 0);
    assert.equal(data.totalHits, data.observedQueries);
    assert.deepEqual(data.rows, [{ code: '150', hits: data.totalHits, territories: [{ code: 'GB', hits: data.totalHits }] }]);
    await result.locator('summary').click();
    assert.match(await result.innerText(), /United Kingdom \(GB\)/);
    assert.match(await result.innerText(), /Unknown or incomplete geography/);
    await page.locator('#continent-refresh').click();
    assert.match(await page.locator('#continent-analytics-status').innerText(), /Try refreshing again/);
    const week = page.waitForResponse(url + endpoint + '?window=7d');
    await page.locator('#continent-window').selectOption('7d');
    assert((await (await week).json()).totalHits >= data.totalHits);
    await result.locator('summary').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await continentPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#continent-window').selectOption('24h');
    await continentPanel.locator(':scope > summary').click();
    assert.deepEqual(geoRequests, ['HEAD ' + countries, 'GET ' + endpoint + '?window=24h', 'GET ' + endpoint + '?window=7d']);
    await countryPanel.locator(':scope > summary').click();
    await page.locator('#country-analytics-results').getByText(/United Kingdom/).waitFor();
    await countryPanel.locator(':scope > summary').click();
  }
  console.log('PASS geography=' + geography + ' continentsFlag=' + continentsFlag + ' requests=' + JSON.stringify(geoRequests));
  await page.locator('#btn-settings').click();
  await page.locator('#twofa-start').click();
  await page.locator('#twofa-setup').waitFor({ state: 'visible' });
  const secret = await page.locator('#twofa-secret').innerText();
  await page.locator('#twofa-code').fill(totp(secret));
  await page.locator('#twofa-confirm').click();
  await page.locator('#twofa-codes').waitFor({ state: 'visible' });
  assert.equal((await page.locator('#twofa-recovery').innerText()).trim().split('\n').length, 8);
  await page.locator('#twofa-done').click();
  await page.locator('#resource-profile').selectOption('eco');
  assert.match(await page.locator('#resource-storage-detail').innerText(), /offline maintenance/);
  assert.match(await page.locator('#resource-storage-detail').innerText(), /Optional databases/);
  let storageReport=(await(await context.request.get(url+'/api/resources')).json()).storage;
  const alertStatus=await context.request.get(url+'/api/v1/security/alerts');assert.equal(alertStatus.status(),200);const alertAvailability=await alertStatus.json();assert.equal(alertAvailability.enabled,securityCore);assert(securityCore?['awaiting-source','learning','observed','gapped','degraded'].includes(alertAvailability.state):alertAvailability.state==='inactive');assert.equal(alertStatus.headers()['cache-control'],'no-store');
  const alertListCode=(await context.request.post(url+'/api/v1/security/alerts',{data:{view:'list'}})).status();assert(securityCore?[200,429,503].includes(alertListCode):alertListCode===404);
  assert.equal(fs.existsSync(path.join(dir,'security-core.sqlite')),securityCore);assert.equal(fs.existsSync(path.join(dir,'security-alerts.sqlite')),securityCore);
  const scopedStatus=await context.request.get(url+'/api/v1/security/first-seen');assert.equal(scopedStatus.status(),200);assert.equal(scopedStatus.headers()['cache-control'],'no-store');const scopedAvailability=await scopedStatus.json();assert.equal(scopedAvailability.enabled,scopedFirstSeen);assert.equal(scopedAvailability.eligibleForAlert,false);assert.equal(scopedAvailability.completeTraffic,false);if(!scopedFirstSeen)assert(!fs.existsSync(path.join(dir,'security-first-seen.sqlite')),'The disabled scoped First Seen runtime must not construct its database');else{const inspection=await context.request.post(url+'/api/v1/security/first-seen',{data:{view:'inspect'}});assert([200,503].includes(inspection.status()));if(inspection.status()===200){const data=await inspection.json();assert.equal(data.result.completeTraffic,false);assert.equal(data.result.eligibleForAlert,false);assert.match(data.result.revision,/^[a-f0-9]{64}$/);}}
  storageReport=(await(await context.request.get(url+'/api/resources')).json()).storage;
  assert.equal(storageReport.ledgerBytes,storageReport.dbBytes+storageReport.walBytes+storageReport.shmBytes+storageReport.journalBytes);
  assert.equal(storageReport.usedBytes,storageReport.ledgerBytes+storageReport.projectionBytes);
  assert.equal(storageReport.projectionBytes,storageReport.projectionFiles.reduce((sum,row)=>sum+row.usedBytes,0));
  for(const name of ['continents.sqlite','country-first-seen.sqlite','network-history.sqlite','segment-history.sqlite','client-history.sqlite','security-core.sqlite','security-alerts.sqlite','security-first-seen.sqlite']){
    const row=storageReport.projectionFiles.find(file=>file.name===name);assert(row);
    assert.equal(row.usedBytes,row.dbBytes+row.walBytes+row.shmBytes+row.journalBytes);
    assert.equal(row.dbBytes>0,fs.existsSync(path.join(dir,name)));
  }

  const floor = page.locator('[data-resource=minFreeBytes]');
  await floor.locator('xpath=ancestor::details').evaluate(details => { details.open = true; });
  await floor.fill('96');
  await page.locator('#resource-pruning').check();
  await page.locator('#resource-preview').click();
  await page.locator('#resource-confirm-row').waitFor({ state: 'visible' });
  assert(await page.locator('#resource-apply').isDisabled());
  await page.locator('#resource-confirm').check();
  await page.locator('#resource-apply').click();
  await page.waitForFunction(() => document.getElementById('resource-message').textContent.startsWith('Saved.'));
  await page.locator('#resource-settings').scrollIntoViewIfNeeded();
  await screenshot('resources-dark.png');
  await page.locator('[data-setting=globe]').check();
  await page.locator('[data-setting=globe]').uncheck();
  await page.locator('[data-setting=sidebar]').selectOption('right');
  await page.locator('#settings-close').click();
  const zoom = page.locator('.maplibregl-ctrl-zoom-in');
  assert((await zoom.boundingBox()).x < 1280 - 350);
  await page.locator('#btn-hide').click();
  assert((await zoom.boundingBox()).x > 1280 - 100);
  await page.locator('#show-panel').click();
  await page.locator('#btn-settings').click();
  await page.locator('[data-preset=daylight]').click();
  await screenshot('resources-light.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#resource-settings').scrollIntoViewIfNeeded();
  await screenshot('resources-mobile.png');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const system = await (await context.request.get(url + '/api/v1/system')).json();
  assert.equal(system.enrichment.apiCalls, 0);
  assert.equal(system.enrichment.provider.mode, 'local');
  assert.equal(system.storage.normalization.version, 3);
  assert.equal(system.storage.normalization.corrected, 5);
  const widget = await (await fetch(url + '/api/homepage', { headers: { 'X-Atlas-Token': 'fixture-widget-token' } })).json();
  assert.equal(widget.topCountry, 'United Kingdom');
  await page.locator('#settings-close').click();
  await page.locator('#btn-logout').click();
  await page.waitForURL('**/login/');
  await login();
  await page.locator('#code-row').waitFor({ state: 'visible' });
  await page.locator('#code').fill(totp(secret, 1));
  await page.locator('button[type=submit]').click();
  await page.waitForURL(url + '/');
  const cookie = (await context.cookies()).find(item => item.name === 'atlas_session');
  assert(cookie.httpOnly);
  assert(cookie.expires > Date.now() / 1000 + 29 * 86400);
  let savedFirstSeen=null;
  if(firstSeenExpected){
    const deadline=Date.now()+70000;
    while(Date.now()<deadline){
      const reader=new DatabaseSync(path.join(dir,'country-first-seen.sqlite'),{readOnly:true});
      try{savedFirstSeen=reader.prepare('SELECT * FROM first_seen WHERE code=?').get('GB');}finally{reader.close();}
      if(savedFirstSeen)break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert(savedFirstSeen,'First-seen country must reach its bounded periodic flush');
  }
  const stopped = once(child, 'exit');
  child.kill();
  await stopped;
  startAtlas();
  let restarted = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const result = await context.request.get(url + '/api/resources');
      if (result.ok()) {
        const settings = await result.json();
        restarted = settings.running.selection.profile === 'eco';
        if (restarted) {
          assert.equal(settings.running.effective.flushMs, 5000);
          assert.equal(settings.running.effective.minFreeBytes, 96 * 1024 ** 2);
          if(savedNetworkHits!==null){const reader=new DatabaseSync(path.join(dir,'network-history.sqlite'),{readOnly:true});try{assert(reader.prepare('SELECT coalesce(sum(hits),0) n FROM hour_counts').get().n>=savedNetworkHits);}finally{reader.close();}}

        }
      }
    } catch { /* process is restarting */ }
    if (restarted) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(restarted, 'Saved profile and authenticated session must survive restart');
  if(clientHistoryExpected){const labels=await(await context.request.get(url+'/api/v1/network/client-metadata')).json();assert(labels.entries.some(e=>e.client==='192.168.1.2'&&e.alias==='Synthetic workstation'&&e.icon==='computer'));assert.equal(labels.passiveNamesEnabled,namesExpected);}
  if(clientHistoryExpected){const declarations=await(await context.request.get(url+'/api/v1/network/client-sources')).json();assert(declarations.entries.some(e=>e.client==='192.168.1.2'&&e.kind==='firewall'));}
  if(clientHistoryExpected)assert(clientQueries()>=savedClientQueries,'Client history survives process restart');
  else assert.equal(fs.existsSync(path.join(dir,'client-history.sqlite')),false);
  if(segmentHistoryExpected)assert(segmentQueries()>=savedSegmentQueries,'Segment history survives process restart');
  if(segmentsExpected){const saved=await context.request.get(url+'/api/v1/network/segments');assert.equal(saved.status(),200);const data=await saved.json();assert.equal(data.revision,1);assert.equal(data.config.segments[0].id,'fixture');}
  const afterRestart = await (await fetch(url + '/api/homepage', {
    headers: { 'X-Atlas-Token': 'fixture-widget-token' }
  })).json();
  assert.equal(afterRestart.topCountry, 'United Kingdom');
  assert(afterRestart.topCountryHits >= widget.topCountryHits);
  const restartedSecurity=await(await context.request.get(url+'/api/v1/security/alerts')).json();assert.equal(restartedSecurity.enabled,securityCore);
  if(securityCore){assert(['awaiting-source','learning','observed','gapped','degraded'].includes(restartedSecurity.state));for(const name of ['security-core.sqlite','security-alerts.sqlite']){const db=new DatabaseSync(path.join(dir,name));try{assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');if(name==='security-core.sqlite'){const state=db.prepare('SELECT baselines_count,evaluations_count FROM state').get();assert.equal(state.baselines_count,0);assert.equal(state.evaluations_count,0);}}finally{db.close();}}}
  if(firstSeenExpected){
    const history=await (await context.request.get(url+'/api/v1/geography/first-seen')).json();
    const country=history.rows.find(row=>row.code==='GB');
    assert(country,'First observed country survives process restart');
    assert.equal(country.firstMs,savedFirstSeen.firstMs);
    assert(country.lastMs>=savedFirstSeen.lastMs);
  }
  if (continents) {
    const persisted = await (await context.request.get(url + endpoint + '?window=7d')).json();
    assert(persisted.totalHits > 0, 'Closed continents survive process restart');
  }
  assert.deepEqual(errors, []);
  console.log('PASS Chromium E2E: login, TOTP, remembered session and profile across restart; resource confirmation; flat/globe; map controls; desktop/light/mobile; local Homepage; Security Core '+(securityCore?'ON with retained SQLite integrity and no startup training':'OFF with no Security files'));
} finally {
  await browser?.close();
  if (child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  await new Promise(resolve => upstream.close(resolve));
  if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid E2E directory');
  fs.rmSync(dir, { recursive: true });
}
