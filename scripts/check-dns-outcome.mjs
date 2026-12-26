// Real MapLibre with synthetic WS/network. Pure outcome contract checks run before browser scenarios.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canDrawObserved, classifyDnsOutcome, DNS_OUTCOMES } from '../public/dns-outcome.js';

const sample = { provenance:'observed', status:'NOERROR', filtered:false };
const coord = { lat:47, lng:8, countryCode:'FR', geoSource:'Fixture-City' };
assert.equal(classifyDnsOutcome(sample), 'observed');
assert.equal(classifyDnsOutcome({ ...sample, filtered:true, status:'REFUSED' }), 'blocked');
assert.equal(classifyDnsOutcome({ ...sample, status:'NXDOMAIN' }), 'failed');
assert.equal(classifyDnsOutcome({ ...sample, status:'SERVFAIL' }), 'failed');
assert.equal(classifyDnsOutcome({ status:'NOERROR', provenance:'inferred' }), 'unknown');
assert.equal(classifyDnsOutcome({ status:'UNRECOGNIZED' }), 'unknown');
assert.equal(canDrawObserved(sample, coord), true);
for (const destination of [null, { lat:'45', lng:0 }, { lat:92, lng:0 }, { lat:0, lng:181 }]) {
  assert.equal(canDrawObserved(sample, destination), false);
}
assert.equal(canDrawObserved({ ...sample, provenance:'inferred' }, coord), false);
assert.equal(canDrawObserved({ ...sample, filtered:true }, coord), false);
const folder = part => fileURLToPath(new URL(part, import.meta.url));
const require = createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT ?
  path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT, 'package.json') : import.meta.url);
const express = require('express');
const { chromium } = require('playwright');
const app = express();
app.use('/vendor/maplibre-gl', express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')), 'dist')));
app.use(express.static(folder('../public/')));
const server = app.listen(0, '127.0.0.1');
let browser;
try {
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const source = await readFile(folder('../public/app.js'), 'utf8');
  browser = await chromium.launch({ executablePath: process.env.ATLAS_TEST_BROWSER || undefined, args: [
    '--disable-background-networking', '--no-proxy-server', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
  ] });
  for (const enabled of [false, true]) {
    const context = await browser.newContext({ viewport: {width:1050,height:800} });
    try {
      let heads = 0, gets = 0, optIn = enabled, ws;
      const errors = [];
      await context.addInitScript(active => {
        // If a former opt-in persisted its mode, capability denial must still fall back to Type.
        localStorage.setItem('atlas.settings.v1', JSON.stringify({
          colorMode: active ? 'type' : 'outcome', maxArcs:10, lifetime:20, labels:false, pulse:false
        }));
      }, enabled);
      await context.routeWebSocket('**/ws', socket => { ws = socket; });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
          if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: source + `
            window.outcomeFixture = { map, arcs };
            const oldSetData = maplibregl.GeoJSONSource.prototype.setData;
            maplibregl.GeoJSONSource.prototype.setData = function(data, ...args) {
              if (this.id === 'atlas' && data?.features)
                window.arcPaint = data.features.filter(feature => feature.properties.k === 'arc').map(feature => feature.properties.c);
              return oldSetData.call(this, data, ...args);
            };` });
          if (url.pathname === '/api/v1/geography/countries') {
            if (route.request().method() === 'HEAD') { heads++; return route.fulfill({ status:optIn ? 204 : 404, headers:{'X-Atlas-Inspector': optIn ? '1' : '0'} }); }
            gets++;
            return route.fulfill({ status:404 });
          }
          if (url.pathname.startsWith('/api/')) return route.fulfill({ status:404, json:{} });
          return route.continue();
        }
        // Keep all provider requests intercepted. No external tile endpoints.
        if (url.pathname.endsWith('/style.json')) return route.fulfill({
          json:{version:8,sources:{},layers:[{id:'map-fixture',type:'background',paint:{'background-color':'#18232b'}}]}
        });
        return route.abort();
      });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      const capability = page.waitForResponse(item => item.url().endsWith('/api/v1/geography/countries') &&
        item.request().method() === 'HEAD');
      await page.goto(origin);
      assert.equal((await capability).status(), enabled ? 204 : 404);
      await page.waitForFunction(() => window.outcomeFixture?.map.getLayer('arc-line'));
      const switcher = page.getByRole('button', {name:'Outcome', exact:true});
      const budget = page.locator('#outcome-arc-budget');
      const label = name => page.locator('#log .log-row').filter({ hasText:name }).locator('.log-meta');
      let id = 0;
      const send = (domain, data = {}, destination = coord) => ws.send(JSON.stringify({
        type:'dns_query', queryId:'q' + ++id, destination,
        data:{ ...sample, domain, queryType:'A', clientIp:'192.0.2.1', elapsed:'2', ...data }
      }));
      assert.ok(ws);
      assert.equal(heads, 1);
      const type = page.getByRole('button', {name:'Record type',exact:true});
      assert(await type.evaluate(el => el.classList.contains('on')));
      await budget.waitFor({state:'hidden'});
      if (!enabled) {
        assert(await switcher.isHidden());
        send('legacy-observed.example');
        send('legacy-inferred.example', {provenance:'inferred'});
        await label('legacy-inferred.example').waitFor();
        assert.equal(await label('legacy-inferred.example').textContent(), '192.0.2.1');
        assert.equal(await page.evaluate(() => window.outcomeFixture.arcs.length), 2);
      } else {
        await switcher.waitFor();
        send('existing-inferred.example', {provenance:'inferred'});
        await label('existing-inferred.example').waitFor();
        assert.equal(await page.evaluate(() => window.outcomeFixture.arcs.length), 1);
        await switcher.click();
        assert.equal(await label('existing-inferred.example').textContent(), 'Unknown');
        assert.equal(await page.evaluate(() => window.outcomeFixture.arcs.length), 0);
        const legend = await page.locator('#legend').innerText();
        for (const { label } of Object.values(DNS_OUTCOMES)) assert(legend.includes(label));
        send('observed.example');
        send('blocked.example', {filtered:true, status:'REFUSED'});
        send('missing.example', {provenance:undefined,status:'NXDOMAIN'}, null);
        send('unlocated.example', {}, null);
        send('inferred.example', {provenance:'inferred'});
        send('invalid.example', {}, {lat:100,lng:0});
        await label('invalid.example').waitFor();
        assert.equal(await label('blocked.example').textContent(), 'Blocked');
        assert.equal(await label('missing.example').textContent(), 'DNS error');
        assert.equal(await label('unlocated.example').textContent(), 'Observed answer');
        assert.deepEqual(await page.evaluate(() => window.outcomeFixture.arcs.map(a => a.domain)), ['observed.example']);
        await page.waitForFunction(color => window.arcPaint?.includes(color), DNS_OUTCOMES.observed.color);
        await page.evaluate(()=>{window.outcomeFixture.arcs[0].t0=performance.now()-11000;});
        await page.waitForFunction(()=>{
          const map=window.outcomeFixture.map;
          return map.queryRenderedFeatures(map.project([8,47]),{layers:['dst']}).some(feature=>feature.properties.countryCode==='FR');
        });
        await page.evaluate(()=>{const map=window.outcomeFixture.map;map.fire('click',{point:map.project([8,47])});});
        assert.equal(await page.locator('#inspector-form [name=country]').inputValue(),'FR');
        assert.equal(await page.locator('#country-inspector').evaluate(el=>el.open),true);
        assert.equal(await page.locator('#inspector-results').innerText(),'');
        assert.equal(gets,0);
        await page.locator('#country-inspector > summary').click();
        for (let i=0;i<11;i++) send('cap-' + i + '.example');
        await page.waitForFunction(() => document.getElementById('outcome-arc-budget').textContent.includes('2 arcs'));
        assert.equal(await page.evaluate(() => window.outcomeFixture.arcs.length), 10);
        assert.equal(gets, 0);
        optIn = false;
        await page.locator('#country-analytics summary').click();
        await switcher.waitFor({state:'hidden'});
        await budget.waitFor({state:'visible'});
        assert.match(await budget.innerText(),/2 arcs omitted/);
        assert(await type.evaluate(el => el.classList.contains('on')));
        assert.equal(heads, 1);
        assert.equal(gets, 1);
      }
      assert.deepEqual(errors, []);
      console.log('PASS DNS outcome flag=' + enabled);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
