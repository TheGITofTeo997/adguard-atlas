import test from 'node:test';
import assert from 'node:assert/strict';
import { basemapController, localStyle } from '../public/offline-basemap.js';

function setup(t, online = true) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const events = {}, calls = [];
  let loaded = false;
  const map = { on: (name, fn) => { events[name] = fn; }, setStyle: (...args) => calls.push(args),
    getStyle: () => ({ sources: { remote: {}, atlas: {} } }), isSourceLoaded: () => loaded };
  const select = basemapController(map, () => {}, () => online);
  return { calls, select, event: (name, data = {}) => events[name](data),
    tick: n => t.mock.timers.tick(n), load: v => { loaded = v; } };
}

test('schematic map ships bounded geometry and no network resources', () => {
  const dark = localStyle(), light = localStyle(true);
  assert.notDeepEqual(dark.layers[0].paint, light.layers[0].paint);
  assert.deepEqual(Object.keys(dark.sources), ['offline-land']);
  const geometry = dark.sources['offline-land'].data.geometry;
  assert.ok(geometry.coordinates.length > 5);
  for (const [ring] of geometry.coordinates) assert.deepEqual(ring[0], ring.at(-1));
  assert.doesNotMatch(JSON.stringify(dark), /https?:|glyphs|sprite|"tiles"/);
  assert.ok(JSON.stringify(dark).length < 8000);
});
test('already offline never attempts the provider', t => {
  const { calls, select } = setup(t, false);
  select('remote', true);
  assert.deepEqual(calls, [[localStyle(true), {diff:false}]]);
});
test('hung style falls back once even under continuous overlay updates', t => {
  const { calls, select, event, tick } = setup(t);
  select('remote', false);
  for (let i=0; i<10; i++) { event('sourcedata', {sourceId:'atlas'}); tick(1000); }
  event('error', {sourceId:'remote', error:Error('tile unavailable')});
  assert.deepEqual(calls, [['remote',{diff:false}], [localStyle(),{diff:false}]]);
});
test('ignores overlay/WebGL errors but handles later hung tiles', t => {
  const {calls, select, event, tick, load} = setup(t);
  select('remote', false); load(true); event('style.load');
  event('error', {sourceId:'atlas', error:Error('invalid overlay')});
  event('error', {sourceId:'remote', error:Error('WebGL unavailable')});
  tick(12000);
  assert.equal(calls.length, 1);
  load(false); event('sourcedataloading', {sourceId:'remote'}); tick(8000);
  assert.deepEqual(calls.at(-1), [localStyle(),{diff:false}]);
});
test('a provider change cancels the previous watchdog', t => {
  const {calls, select, event, tick} = setup(t);
  select('first', false); tick(7500); select('second', true); tick(7000);
  assert.equal(calls.length, 2);
  event('error', {error:Error('style unavailable')});
  assert.deepEqual(calls.at(-1), [localStyle(true),{diff:false}]);
});
