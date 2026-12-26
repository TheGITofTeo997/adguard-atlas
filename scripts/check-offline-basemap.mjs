// Standalone, synthetic, no AdGuard account or external tiles. Optional ATLAS_TEST_BROWSER
// points at an installed Chromium/Edge; otherwise use Playwright's own Chromium.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
// For offline validation of a source-only checkout, optionally read existing locked dependencies.
const require = createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT ?
  path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT, 'package.json') : import.meta.url);
const express = require('express');
const { chromium } = require('playwright');
import { fileURLToPath } from 'node:url';
const folder = rel => fileURLToPath(new URL(rel, import.meta.url));
const app = express();
app.use('/vendor/maplibre-gl', express.static(path.join(path.dirname(require.resolve('maplibre-gl/package.json')), 'dist')));
app.use(express.static(folder('../public/')));
const http = app.listen(0, '127.0.0.1');
let browser;
try {
  await once(http, 'listening');
  const origin = 'http://127.0.0.1:' + http.address().port;
  const appJS = await readFile(folder('../public/app.js'), 'utf8');
  // Capture the real Map/GeoJSONSource only in this test's intercepted app response.
  const instrumented = appJS + `
    window.testAtlas = map; window.testGotArc = false;
    const sourceUpdate = maplibregl.GeoJSONSource.prototype.setData;
    maplibregl.GeoJSONSource.prototype.setData = function(data, ...args) {
      if (this.id === 'atlas' && data?.features?.some(f => f.properties.k === 'arc')) window.testGotArc = true;
      return sourceUpdate.call(this, data, ...args);
    };`;
  browser = await chromium.launch({ executablePath: process.env.ATLAS_TEST_BROWSER || undefined,
    args: ['--disable-background-networking', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  for (const mode of ['no-network', 'style-error', 'tile-error']) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      let styles = 0, tiles = 0, ws;
      const errors = [];
      const globe = mode === 'tile-error';
      await context.addInitScript(({offline, globe}) => {
        Object.defineProperty(navigator, 'onLine', { get: () => !offline });
        localStorage.setItem('atlas.settings.v1', JSON.stringify({ globe, labels: false }));
      }, { offline: mode === 'no-network', globe });
      await context.routeWebSocket('**/ws', route => { ws = route; });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
          if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: instrumented });
          return route.continue();
        }
        if (url.pathname.endsWith('style.json')) {
          styles++;
          if (mode === 'tile-error') return route.fulfill({ json: { version: 8,
            sources: { remote: { type: 'raster', tiles: ['https://tiles.invalid/{z}/{x}/{y}.png'], tileSize: 256 } },
            layers: [{ id: 'remote', type: 'raster', source: 'remote' }] } });
        } else if (url.hostname === 'tiles.invalid') tiles++;
        return route.abort('failed');
      });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(origin);
      await page.waitForFunction(() => {
        const m = window.testAtlas;
        return !!(m?.getLayer('arc-line') && m.getLayer('offline-coast') && m.isSourceLoaded('offline-land') &&
          m.queryRenderedFeatures({layers: ['offline-coast']}).length > 0);
      });
      assert.equal(await page.evaluate(() => window.testAtlas.getProjection().type), globe ? 'globe' : 'mercator');
      assert.ok(ws, 'local synthetic stream connected');
      ws.send(JSON.stringify({ type: 'dns_query', queryId: 'offline-1',
        data: { domain: 'atlas.example', queryType: 'A', clientIp: '192.0.2.1' },
        destination: { lat: 45, lng: 8 } }));
      await page.waitForFunction(() => window.testGotArc);
      await page.locator('#log .log-domain').filter({ hasText: 'atlas.example' }).waitFor();
      assert.equal(styles, mode === 'no-network' ? 0 : 1);
      assert.equal(tiles > 0, mode === 'tile-error');
      assert.deepEqual(errors, []);
      console.log('PASS', mode, globe ? 'globe' : 'mercator', 'local land and real arc');
    } finally { await context.close(); }
  }
} finally { await browser?.close(); http.closeAllConnections(); await new Promise(resolve => http.close(resolve)); }
