import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createStore} from '../server/store.js';
import {ClientSourceAwareness as Model, CLIENT_SOURCE_LIMITS as L} from '../server/client-source-awareness.js';
const client = '192.0.2.1', empty = () => createStore(null);

test('default unknown makes no device, VLAN, inventory or automatic shared-source claim', () => {
  const store = empty(), before = JSON.stringify(store.data), model = new Model(store, 'a');
  assert.deepEqual(model.resolve(client), {instance: 'a', client, sharedSourceState: 'unknown', kind: null,
    source: 'unavailable', identityScope: 'observed-address-per-instance', deviceIdentityKnown: false,
    hiddenDevicesKnown: false, revision: 0});
  assert.equal(JSON.stringify(store.data), before);
});
test('manual declarations canonicalize addresses and clearing restores unknown without changing other metadata', () => {
  const store = empty(); store.update({clientMetadataOverrides: {fixture: 'preserved'}, twofa: {fixture: true}});
  const model = new Model(store, 'a');
  model.set('::ffff:192.0.2.1', 'firewall', 0);
  assert.equal(model.resolve(client).sharedSourceState, 'configured-shared');
  assert.equal(model.resolve(client).source, 'manual-declaration');
  assert.equal(model.resolve(client).kind, 'firewall');
  model.set(client, 'aggregator', 1);
  assert.equal(model.snapshot().entries.length, 1);
  model.set(client, null, 2);
  assert.equal(model.resolve(client).sharedSourceState, 'unknown');
  assert.deepEqual(store.data.twofa, {fixture: true});
  assert.deepEqual(store.data.clientMetadataOverrides, {fixture: 'preserved'});
});
test('instance scopes and snapshots exclude other instances and auth secrets', () => {
  const store = empty(); store.update({sessionSecret: 'fixture-private'});
  const a = new Model(store, 'a'); a.set(client, 'firewall', 0);
  const b = new Model(store, 'b');
  assert.equal(b.resolve(client).sharedSourceState, 'unknown');
  b.set(client, 'shared', 1); a.reload();
  assert.equal(a.resolve(client).kind, 'firewall');
  assert.equal(b.resolve(client).kind, 'shared');
  assert.equal(a.snapshot().entries.length, 1);
  assert(!JSON.stringify(a.snapshot()).includes('fixture-private'));
  assert(Object.isFrozen(a.snapshot().entries[0]));
});
test('IPv6 canonicalization does not create duplicate source identities', () => {
  const model = new Model(empty(), 'a');
  model.set('2001:0db8:0:0:0:0:0:1', 'shared', 0);
  model.set('2001:db8::1', 'firewall', 1);
  assert.equal(model.snapshot().entries.length, 1);
  assert.equal(model.resolve('2001:db8::1').kind, 'firewall');
});
test('hostnames, MAC, CIDR, zones, multicast and invented individual/source evidence are rejected', () => {
  const store = empty(), model = new Model(store, 'a'), before = JSON.stringify(store.data);
  for (const address of ['host.fixture', 'aa:bb:cc:dd:ee:ff', '192.0.2.0/24', 'fe80::1%eth0', '0.0.0.0', '224.0.0.1', 'ff02::1'])
    assert.throws(() => model.set(address, 'shared', 0), /invalid-client/);
  for (const kind of ['individual', 'detected', 'snat-inferred', undefined, {kind: 'firewall', vlanId: 10}])
    assert.throws(() => model.set(client, kind, 0), /invalid-kind/);
  assert.equal(JSON.stringify(store.data), before);
});
test('corrupt saved records fail without overwrite, including canonical duplicate and extra hidden identities', () => {
  for (const value of [null, {version: 2, revision: 0, entries: []}, {version: 1, revision: -1, entries: []},
    {version: 1, revision: 0, entries: [{instance: 'a', client, kind: 'shared', hiddenDevices: ['invented']}]},
    {version: 1, revision: 0, entries: [client, '::ffff:192.0.2.1'].map(client => ({instance: 'a', client, kind: 'shared'}))}]) {
    const store = empty(); store.update({clientSourceDeclarations: value}); const before = JSON.stringify(store.data);
    assert.throws(() => new Model(store, 'a')); assert.equal(JSON.stringify(store.data), before);
  }
});
test('global revisions reject stale writers, reload preserves unrelated instance edits and guards overflow', () => {
  const store = empty(), a = new Model(store, 'a'), b = new Model(store, 'b');
  a.set(client, 'shared', 0);
  assert.throws(() => b.set(client, 'shared', 0), /revision-conflict/);
  b.reload(); b.set(client, 'aggregator', 1); a.reload();
  assert.equal(a.resolve(client).kind, 'shared');
  store.update({clientSourceDeclarations: {version: 1, revision: Number.MAX_SAFE_INTEGER, entries: []}});
  a.reload(); assert.throws(() => a.set(client, 'shared', Number.MAX_SAFE_INTEGER), /revision-budget/);
});
test('entry and byte budgets refuse whole edits without evicting declarations', () => {
  for (const instance of ['a', 'x'.repeat(128), '界'.repeat(128)]) {
    const store = empty(), model = new Model(store, instance); let refused = false;
    for (let i = 0; i <= L.entries; i++) {
      const before = JSON.stringify(store.data);
      try { model.set('10.0.' + Math.floor(i / 256) + '.' + i % 256, 'aggregator', i); }
      catch (error) { assert.match(error.code, /budget/); assert.equal(JSON.stringify(store.data), before); refused = true; break; }
    }
    assert(refused); assert(model.snapshot().entries.length <= L.entries);
  }
  const store = empty(); store.update({clientSourceDeclarations: {version: 1, revision: 0, entries: Array.from({length: 256}, (_, i) =>
    ({instance: '界'.repeat(128), client: '10.0.0.' + i, kind: 'aggregator'}))}});
  assert.throws(() => new Model(store, 'a'), /byte-budget/);
});
test('failed save preserves revision and visible declarations; successful file restart retains manual provenance', t => {
  const store = empty(), model = new Model(store, 'a'), update = store.update;
  model.set(client, 'shared', 0);
  store.update = () => { throw Error('fixture write failure'); };
  assert.throws(() => model.set(client, null, 1), /fixture write failure/);
  assert.equal(model.resolve(client).kind, 'shared'); assert.equal(model.snapshot().revision, 1);
  store.update = update; model.set(client, null, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-source-awareness-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  new Model(createStore(dir), 'a').set(client, 'firewall', 0);
  const restored = new Model(createStore(dir), 'a');
  assert.equal(restored.resolve(client).kind, 'firewall');
  assert.equal(restored.resolve(client).source, 'manual-declaration');
  assert.equal(restored.resolve(client).hiddenDevicesKnown, false);
});
