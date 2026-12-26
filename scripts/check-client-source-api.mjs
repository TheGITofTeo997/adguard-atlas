import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {createStore} from '../server/store.js';
import {createAuth} from '../server/auth.js';
import {ClientSourceAwareness as Model} from '../server/client-source-awareness.js';
import {registerClientSourceRoutes, decorateClientSources} from '../server/client-source-routes.js';
const require = createRequire(process.env.ATLAS_TEST_DEPENDENCY_ROOT ? path.resolve(process.env.ATLAS_TEST_DEPENDENCY_ROOT, 'package.json') : import.meta.url);
const express = require('express'), route = '/api/v1/network/client-sources', client = '192.0.2.1';
async function fixture(t, {enabled = true, broken = false} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-source-api-')), store = createStore(dir);
  store.update({twofa: {secret: 'fixture-secret'}, clientMetadataOverrides: {fixture: 'preserved'}});
  let allowed = true, model = new Model(store, 'fixture', {canWrite: () => allowed}), cookie;
  const proxy = {reload: () => model.reload(), resolve: (...a) => model.resolve(...a), set: (...a) => model.set(...a)};
  const auth = createAuth({user: 'fixture', password: 'synthetic-only', secret: 'fixture-auth'});
  auth.issue({cookie(k, v) { cookie = k + '=' + v; }}, false);
  const app = express(); app.use(auth.require);
  registerClientSourceRoutes(app, {enabled, sources: broken ? null : proxy, json: express.json({limit: '2kb', inflate: false})});
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await new Promise(r => server.close(r)); fs.rmSync(dir, {recursive: true, force: true}); });
  const request = (method = 'GET', body, headers = {}) => fetch(origin + route, {method,
    headers: {Cookie: cookie, ...(body === undefined ? {} : {'Content-Type': 'application/json'}), ...headers},
    ...(body === undefined ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)})});
  return {store, proxy, origin, request, set allowed(v) { allowed = v; }, get model() { return model; },
    restart() { model = new Model(createStore(dir), 'fixture'); }};
}
const change = {revision: 0, client: '::ffff:192.0.2.1', kind: 'firewall'};
test('auth and disabled gate reject reads and writes without settings mutation', async t => {
  const f = await fixture(t, {enabled: false}), before = JSON.stringify(f.store.data);
  assert.equal((await fetch(f.origin + route, {headers: {Accept: 'application/json'}})).status, 401);
  for (const method of ['GET', 'PUT']) { const r = await f.request(method, method === 'PUT' ? change : undefined);
    assert.equal(r.status, 404); assert.equal(r.headers.get('cache-control'), 'no-store'); }
  assert.equal(JSON.stringify(f.store.data), before);
});
test('manual source declaration survives restart, conflicts on stale revision and clears to unknown', async t => {
  const f = await fixture(t); let r = await f.request('PUT', change), d = await r.json();
  assert.equal(r.status, 200); assert.equal(d.sourceAwareness.client, client);
  assert.equal(d.sourceAwareness.sharedSourceState, 'configured-shared'); assert.equal(d.sourceAwareness.hiddenDevicesKnown, false);
  assert.equal(d.sourceAwareness.source, 'manual-declaration'); assert.equal(d.snapshot.revision, 1);
  assert(!JSON.stringify(d).includes('fixture-secret')); assert.equal((await f.request('PUT', change)).status, 409);
  f.restart(); d = await (await f.request()).json(); assert.equal(d.entries[0].kind, 'firewall');
  r = await f.request('PUT', {revision: 1, client, kind: null});
  assert.equal(r.status, 200); assert.equal((await r.json()).sourceAwareness.sharedSourceState, 'unknown');
  assert.deepEqual(f.store.data.clientMetadataOverrides, {fixture: 'preserved'});
});
test('origin, compression, size, malformed body and hidden identity fields fail before mutation', async t => {
  const f = await fixture(t), before = JSON.stringify(f.store.data);
  assert.equal((await f.request('PUT', change, {Origin: 'https://other.invalid'})).status, 403);
  assert.equal((await f.request('PUT', change, {'Sec-Fetch-Site': 'cross-site'})).status, 403);
  assert.equal((await f.request('PUT', change, {'Content-Type': 'text/plain'})).status, 415);
  assert.equal((await f.request('PUT', change, {'Content-Encoding': 'gzip'})).status, 400);
  assert.equal((await f.request('PUT', 'x'.repeat(2100))).status, 413);
  assert.equal((await f.request('PUT', '{')).status, 400);
  for (const b of [{...change, instance: 'other'}, {...change, client: 'host.fixture'}, {...change, kind: 'individual'},
    {...change, kind: '<img src=x>'}, {...change, mac: 'invented'}, {...change, vlanId: 10}, {...change, kind: undefined}])
    assert.equal((await f.request('PUT', b)).status, 400);
  assert.equal(JSON.stringify(f.store.data), before);
});
test('storage pressure and full settings budget refuse without losing declarations or auth', async t => {
  const f = await fixture(t); f.allowed = false;
  assert.equal((await f.request('PUT', change)).status, 503); assert.equal(f.model.snapshot().revision, 0);
  f.allowed = true; f.store.update({syntheticPadding: 'x'.repeat(262144)});
  const before = JSON.stringify(f.store.data), r = await f.request('PUT', change);
  assert.equal(r.status, 400); assert.equal((await r.json()).error, 'client-source-settings-budget');
  assert.equal(JSON.stringify(f.store.data), before); assert.equal(f.model.snapshot().revision, 0);
});
test('save failure and commit followed by lost acknowledgement require explicit reload', async t => {
  const f = await fixture(t), set = f.proxy.set;
  f.proxy.set = () => { throw Error('private-fixture-path'); };
  let r = await f.request('PUT', change); assert.equal(r.status, 503);
  assert.equal((await r.json()).error, 'client-source-save-failed'); assert.equal(f.model.snapshot().revision, 0);
  f.proxy.set = (...a) => { set(...a); throw Error('lost-ack'); };
  r = await f.request('PUT', change); assert.equal(r.status, 503);
  const snapshot = await (await f.request()).json(); assert.equal(snapshot.revision, 1); assert.equal(snapshot.entries[0].kind, 'firewall');
});
test('current overlay never rewrites historical attribution; corrupt declarations preserve history', async t => {
  const f = await fixture(t); f.model.set(client, 'shared', 0);
  new Model(f.store, 'other').set(client, 'firewall', 1);
  const profile = {client, identity: {sharedSourceState: 'unknown'}, metrics: {queries: 7}, segments: [{name: 'Historical'}]}, before = JSON.stringify(profile);
  const result = decorateClientSources(profile, 'profile', f.model);
  assert.equal(JSON.stringify(profile), before); assert.equal(result.identity.sharedSourceState, 'unknown');
  assert.equal(result.sourceAwareness.kind, 'shared'); assert.equal(result.metrics, profile.metrics);
  for (const sources of [null, {reload() { throw Error('corrupt'); }}, {reload() {}, resolve() { throw Error('corrupt'); }}]) {
    assert.deepEqual(decorateClientSources(profile, 'profile', sources).sourceAwareness, {state: 'unavailable'});
    assert.equal(decorateClientSources({rows: [{client, lastMs: 1}]}, 'directory', sources).rows[0].lastMs, 1);
  }
  const g = await fixture(t, {broken: true}); assert.equal((await g.request()).status, 503);
});
