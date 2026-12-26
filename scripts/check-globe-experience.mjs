// Uses the real MapLibre browser renderer, with separate synthetic WS, settings and capability responses.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    const context = await browser.newContext({ reducedMotion: 'no-preference', viewport: {width:1050,height:800} });
    try {
      let heads = 0, styles = 0, gets = 0;
      let enabledResponse = enabled;
      const errors = [];
      await context.addInitScript(() => localStorage.setItem('atlas.settings.v1', JSON.stringify({ globe:true })));
      await context.routeWebSocket('**/ws', () => {});
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
          if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript',
            body: source + '\nwindow.globeFixture = map;' });
          if (url.pathname === '/api/v1/geography/countries') {
            if (route.request().method() === 'HEAD') { heads++; return route.fulfill({ status: enabledResponse ? 204 : 404 }); }
            gets++;
            return route.fulfill({ status: 404 });
          }
          if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
          return route.continue();
        }
        if (url.pathname.endsWith('/style.json')) {
          styles++;
          return route.fulfill({ json: { version: 8, sources: {}, layers: [
            { id: 'synthetic-remote', type: 'background', paint: { 'background-color': '#18232b' } }
          ] } });
        }
        return route.abort();
      });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      const capability = page.waitForResponse(item => item.url().endsWith('/api/v1/geography/countries') &&
        item.request().method() === 'HEAD');
      await page.goto(origin);
      assert.equal((await capability).status(), enabled ? 204 : 404);
      await page.waitForFunction(() => window.globeFixture?.getLayer('arc-line') && window.globeFixture.getProjection().type === 'globe');
      const center = () => page.evaluate(() => window.globeFixture.getCenter().lng);
      const stable = async () => {
        const lng = await center();
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)));
        assert.equal(await center(), lng);
      };
      const tools = page.locator('#globe-active-controls');
      const rotate = page.getByRole('button', {name:'Rotate globe (local map)'});
      const cinema = page.getByRole('button', {name:'Cinematic view', exact:true});
      const pause = page.getByRole('button', {name:'Pause rotation', exact:true});
      const restore = page.getByRole('button', {name:'Restore selected basemap'});
      const settings = () => page.locator('#btn-settings').click();
      const close = () => page.locator('#settings-close').click();
      const turn = async () => {
        await settings();
        await rotate.click();
        await page.waitForFunction(() => window.globeFixture.getLayer('offline-coast') && window.globeFixture.getLayer('arc-line'));
        await pause.waitFor();
        const lng = await center();
        await page.waitForFunction(start => window.globeFixture.getCenter().lng !== start, lng);
      };
      assert.equal(heads, 1);
      await stable();
      await settings();
      if (!enabled) {
        assert(await rotate.isHidden());
        assert(await cinema.isHidden());
        assert(await tools.isHidden());
        assert.equal(styles, 1);
        assert.equal(gets, 0);
        await close();
        await stable();
      } else {
        await cinema.click();
        assert(await page.locator('#panel').isHidden());
        assert(await page.locator('#show-panel').isHidden());
        assert(await page.getByRole('button', {name:'Exit cinematic view'}).isVisible());
        await stable();
        assert.equal(styles, 1, 'cinematic does not switch basemap or animate');
        await page.keyboard.press('Escape');
        assert(await page.locator('#panel').isVisible());
        assert(await page.locator('#btn-settings').evaluate(element => element === document.activeElement));
        await turn();
        assert.equal(styles, 1, 'rotation on local map does not request remote style');
        await page.locator('#map canvas').dispatchEvent('pointerdown');
        await pause.waitFor({state:'hidden'});
        await stable();
        assert(await restore.isVisible());
        await restore.click();
        await page.waitForFunction(() => window.globeFixture.getLayer('synthetic-remote'));
        assert.equal(styles, 2, 'selected remote style returns only after explicit restore');
        await turn();
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await pause.waitFor({state:'hidden'});
        await stable();
        await page.evaluate(() => {
          delete document.hidden;
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await stable();
        await turn();
        await page.emulateMedia({ reducedMotion:'reduce' });
        await pause.waitFor({state:'hidden'});
        await stable();
        await settings();
        assert(await rotate.isDisabled());
        assert(await cinema.isEnabled());
        await close();
        await page.emulateMedia({ reducedMotion:'no-preference' });
        await turn();
        enabledResponse = false;
        await page.locator('#country-analytics summary').click();
        await page.locator('#country-analytics').waitFor({state:'hidden'});
        await pause.waitFor({state:'hidden'});
        await stable();
        await settings();
        assert(await rotate.isHidden());
        assert(await cinema.isHidden());
        assert.equal(gets, 1); // only the explicit country-panel action, never globe effects
        assert.equal(heads, 1); // same one-shot capability used across both features
      }
      assert.deepEqual(errors, []);
      console.log('PASS globe experience flag=' + enabled);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
