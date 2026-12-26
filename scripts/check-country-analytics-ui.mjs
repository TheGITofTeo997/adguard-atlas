// Browser fixture uses the real sidebar HTML/styles/module but no map or upstream state.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';

const require = createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT ?
  path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT, 'package.json') : import.meta.url);
const { chromium } = require('playwright');
const source = name => readFile(fileURLToPath(new URL('../public/' + name, import.meta.url)), 'utf8');
const files = {
  '/': ['text/html', (await source('index.html')).replace('id="loading" class="loading"', 'id="loading" class="loading" hidden').replace('<script type="module" src="/app.js"></script>',
    '<script type="module">import { initCountryAnalytics } from "/country-analytics-ui.js"; initCountryAnalytics();</script>')],
  '/country-analytics-ui.js': ['text/javascript', await source('country-analytics-ui.js')],
  '/styles.css': ['text/css', await source('styles.css')]
};
const requests = [];
let enabled = false;
let authorized = true;
let data;
const endpoint = '/api/v1/geography/countries';
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === endpoint) {
    assert.equal(request.headers.accept, 'application/json');
    requests.push([request.method, url.searchParams.get('window')]);
    if (!authorized || !enabled) { response.writeHead(authorized ? 404 : 401).end(); return; }
    if (request.method === 'HEAD') { response.writeHead(204).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    return;
  }
  if (!(url.pathname in files)) { response.writeHead(404).end(); return; }
  const [type, body] = files[url.pathname];
  response.writeHead(200, { 'content-type': type + '; charset=utf-8' }).end(body);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.ATLAS_TEST_BROWSER || undefined, args: [
    '--disable-background-networking', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
  ] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const panel = page.locator('#country-analytics'), status = page.locator('#country-analytics-status');
  const checkCapability = async expected => {
    const response = page.waitForResponse(item => item.url().includes(endpoint) && item.request().method() === 'HEAD');
    await page.goto(origin);
    assert.equal((await response).status(), expected);
  };
  await checkCapability(404);
  assert(await panel.isHidden());
  assert.deepEqual(requests.splice(0), [['HEAD', null]]);
  authorized = false;
  await checkCapability(401);
  assert(await panel.isHidden());
  assert.deepEqual(requests.splice(0), [['HEAD', null]]);
  enabled = authorized = true;
  await checkCapability(204);
  await panel.waitFor({ state: 'visible' });
  assert.deepEqual(requests.splice(0), [['HEAD', null]]);
  const end = Date.parse('2026-12-09T15:00:00Z');
  const h24 = 86_400_000;
  const makeData = (window, length, totalHits, before, rows) => ({
    window, unit: 'observed-country-hit', unknownHits: null, currentMinuteExcluded: true,
    current: { fromMs: end - length, toMs: end, totalHits, coverage: 'partial', knownGapCount: 0 },
    previous: { fromMs: end - 2*length, toMs: end - length, totalHits: before,
      coverage: 'gapped', knownGapCount: 1 },
    rows
  });
  const malicious = '<img src=x onerror=alert(1)> XXX ' + 'N'.repeat(100);
  data = makeData('24h', h24, 40, 100, [
    { country: malicious, currentHits: 10, previousHits: 20, currentShare: 0.25, previousShare: 0.20, deltaHits: -10 }
  ]);
  await panel.locator('summary').click();
  const result = panel.locator('#country-analytics-results');
  await result.getByText('25%', { exact: false }).waitFor();
  assert.match(await result.innerText(), /Hits with unknown geography: unavailable/);
  assert.match(await result.innerText(), /Partial coverage/);
  assert.match(await result.innerText(), /Known coverage gaps: 1/);
  assert.match(await result.innerText(), /Blocked queries and inferred destinations are excluded/);
  assert.match(await result.innerText(), /-10 hits/);
  assert((await result.innerText()).includes(malicious));
  assert.equal(await result.locator('img').count(), 0);
  assert.equal(await result.getByLabel('Current: 10 of 40 observed country hits').count(), 1);
  assert.deepEqual(requests.splice(0), [['GET', '24h']]);
  assert(await page.evaluate(() => document.getElementById('panel').scrollWidth <= document.getElementById('panel').clientWidth));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  assert(await result.isVisible());
  await panel.getByRole('button', { name: 'Refresh' }).click();
  assert.match(await status.innerText(), /Try refreshing again in/);
  assert.deepEqual(requests.splice(0), []);
  data = makeData('7d', 7*h24, 0, 0, []);
  data.previous = { ...data.previous, coverage: 'unverified', knownGapCount: 0 };
  await panel.getByRole('combobox').selectOption('7d');
  await result.getByText('No observed country hits', { exact: false }).waitFor();
  assert.match(await result.innerText(), /This does not establish that there was no DNS traffic/);
  assert.match(await result.innerText(), /Coverage unverified/);
  assert.deepEqual(requests.splice(0), [['GET', '7d']]);
  await panel.getByRole('combobox').selectOption('24h');
  await result.getByText('25%', { exact: false }).waitFor();
  assert.deepEqual(requests.splice(0), []);
  await panel.locator('summary').click();
  await panel.locator('summary').click();
  await result.getByText('25%', { exact: false }).waitFor();
  assert.deepEqual(requests.splice(0), []);
  assert.deepEqual(errors, []);
  console.log('PASS country trends: opt-in capability, lazy load, observed share and gap/unknown labels, no injection, mobile/light, cache and cadence');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
