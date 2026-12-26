import { DNSPoller as Poller } from '../server/dns-poller.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createAuth } from '../server/auth.js';
import { createStore } from '../server/store.js';
import { AnalyticsStore } from '../server/analytics-store.js';
import { ResourceSettings, resourceSelection, resourceValues } from '../server/resource-settings.js';
import { StorageHealth } from '../server/storage-health.js';

function directory(t) {
  const root = path.resolve('work-test-resources');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  t.after(() => {
    if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid test directory');
    fs.rmSync(dir, { recursive: true });
  });
  return dir;
}
const auth = createAuth({ user: 'test', password: 'fixture', secret: 'resource-test-key' });

test('preset defaults and validated overrides match the resource targets', () => {
  const balanced = resourceValues(resourceSelection());
  assert.equal(balanced.rawDays, 30);
  assert.equal(balanced.flushMs, 2000);
  assert.equal(balanced.rollupDays, 180);
  assert.equal(balanced.maxPending, 10000);
  assert.equal(balanced.databaseBytes, 5 * 1024 ** 3);
  assert.equal(resourceValues(resourceSelection({ profile: 'eco' })).geoConcurrency, 1);
  assert.equal(resourceValues(resourceSelection({ profile: 'eco' })).flushMs, 5000);
  assert.equal(resourceValues(resourceSelection({ profile: 'performance' })).flushMs, 1000);
  assert.equal(resourceValues(resourceSelection({ profile: 'performance' })).maxArcs, 1000);
  assert.equal(resourceValues(resourceSelection({ overrides: { pollMs: 6000 } })).pollMs, 6000);
  for (const invalid of [
    { profile: 'invalid' }, { mode: 'invalid' }, { pruningEnabled: 'true' },
    { overrides: { pollMs: 999 } }, { overrides: { geoConcurrency: 5 } },
    { overrides: { rawDays: 100, rollupDays: 50 } },
    { overrides: { databaseBytes: NaN } }, { overrides: { maxPending: 1.5 } },
    { overrides: { unsupported: 1 } }
  ]) assert.throws(() => resourceSelection(invalid));
});

test('saved profiles survive reopening while the running configuration awaits restart', t => {
  const dir = directory(t);
  const store = createStore(dir);
  const resources = new ResourceSettings(store, auth);
  const plan = resources.preview({ profile: 'performance', mode: 'continuous' });
  assert.equal(plan.requiresPruningConfirmation, false);
  resources.apply(plan.ticket);
  assert.equal(resources.snapshot().running.selection.profile, 'balanced');
  assert.equal(resources.snapshot().selection.profile, 'performance');
  assert.throws(() => resources.apply(plan.ticket), /Preview again/);
  const restarted = new ResourceSettings(createStore(dir), auth);
  assert.equal(restarted.snapshot().running.selection.profile, 'performance');
  assert.equal(restarted.snapshot().running.selection.mode, 'continuous');
});

test('enabling pruning and shortening retention require explicit confirmation', () => {
  const store = createStore(null);
  const resources = new ResourceSettings(store, auth);
  const shortened = resources.preview({ profile: 'eco' });
  assert.equal(shortened.requiresPruningConfirmation, true);
  assert.throws(() => resources.apply(shortened.ticket), /Confirm retention/);
  assert.equal(resources.current().revision, 0);
  resources.apply(shortened.ticket, true);
  const enabled = resources.preview({ profile: 'eco', pruningEnabled: true });
  assert.equal(enabled.requiresPruningConfirmation, true);
  resources.apply(enabled.ticket, true);
  assert.equal(resources.current().selection.pruningEnabled, true);
});

test('failed settings writes and expired previews preserve the previous selection', () => {
  const store = createStore(null);
  const resources = new ResourceSettings(store, auth);
  const before = resources.current();
  const plan = resources.preview({ profile: 'performance' });
  store.update = () => { throw new Error('disk unavailable'); };
  assert.throws(() => resources.apply(plan.ticket), /disk unavailable/);
  assert.deepEqual(resources.current(), before);
  const expired = auth.seal({ k: 'resource-change', revision: 0, selection: {} }, -1);
  assert.throws(() => resources.apply(expired), /expired/);
});

test('retention deletes bounded raw batches and cascades answers, preserving newer rollups', t => {
  const dir = directory(t);
  const db = new AnalyticsStore(path.join(dir, 'analytics.sqlite'));
  try {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const make = days => {
      const timestamp = new Date(now - days * 86400000);
      return { timestamp, timestampRaw: timestamp.toISOString(), domain: 'fixture.example',
        type: 'A', client: 'test', answer: ['1.1.1.1'] };
    };
    db.commitPage('fixture', [make(200), make(40), make(0)], { newScan: true, scan: null, watermark: now });
    for (const row of db.pending()) db.complete(row.id, [{ ip: '1.1.1.1', destination: { country: 'Italy' } }]);
    assert.equal(db.prune({ pruningEnabled: false }, now).enabled, false);
    assert.equal(db.counts().events, 3);
    const policy = { pruningEnabled: true, rawDays: 30, rollupDays: 180 };
    assert.equal(db.prune(policy, now, 1).raw, 1);
    assert.equal(db.counts().events, 2);
    assert.equal(db.db.prepare('SELECT count(*) n FROM dns_answers').get().n, 2);
    assert.equal(db.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 2);
    assert.equal(db.prune(policy, now, 1).raw, 1);
    assert.equal(db.counts().events, 1);
    assert.equal(db.snapshot(now).topCountryHits, 1);
    assert.equal(db.eventCount, 1);
  } finally { db.close(); }
});

test('failed retention leaves raw records, answers and accounting unchanged', t => {
  const db = new AnalyticsStore(path.join(directory(t), 'analytics.sqlite'));
  try {
    const timestamp = new Date('2025-01-01T00:00:00Z');
    db.commitPage('fixture', [{ timestamp, timestampRaw: timestamp.toISOString(), answer: [] }], {
      newScan: true, scan: null, watermark: Number(timestamp)
    });
    db.db.exec("CREATE TRIGGER prevent_prune BEFORE DELETE ON dns_events BEGIN SELECT RAISE(ABORT,'prune interrupted'); END;");
    assert.throws(() => db.prune({ pruningEnabled: true, rawDays: 7, rollupDays: 90 }), /prune interrupted/);
    assert.equal(db.counts().events, 1);
    assert.equal(db.eventCount, 1);
    assert.equal(db.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 1);
  } finally { db.close(); }
});

test('storage monitor accounts for WAL and stops writes at critical watermark', t => {
  const file = path.join(directory(t), 'fake.sqlite');
  fs.writeFileSync(file, Buffer.alloc(80));
  const health = new StorageHealth(file, 100, 0);
  assert.equal(health.sample(0).state, 'degraded');
  fs.writeFileSync(file + '-wal', Buffer.alloc(16));
  assert.equal(health.sample(2000).state, 'critical');
  assert.equal(health.last.usedBytes, 96);
  assert.throws(() => health.assertWritable(), /storage critical/);
  fs.truncateSync(file, 20);
  fs.truncateSync(file + '-wal', 0);
  assert.equal(health.sample(Date.now() + 2000).state, 'healthy');
});

test('GeoIP concurrency is bounded and waits for active workers even when one fails', async () => {
  let active = 0;
  let peak = 0;
  const poller = new Poller({}, { getSource() { return {}; }, async lookup(ip) {
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 3));
      if (ip === '1.1.1.2') throw new Error('fixture failure');
      return null;
    } finally { active--; }
  } }, { geoConcurrency: 2 });
  await assert.rejects(poller.processDNSEntry({ timestamp: new Date(), type: 'A',
    answer: [1, 2, 3, 4, 5].map(n => `1.1.1.${n}`) }), /fixture failure/);
  assert.equal(peak, 2);
  assert.equal(active, 0);
});

test('storage pressure defers writes without advancing checkpoint or enrichment', t => {
  let blocked = false;
  const health = { quotaBytes: 1024 ** 2, assertWritable() {
    if (blocked) throw new Error('storage critical');
  } };
  const db = new AnalyticsStore(path.join(directory(t), 'analytics.sqlite'), { storageHealth: health });
  try {
    const timestamp = new Date();
    const event = { timestamp, timestampRaw: timestamp.toISOString(), answer: ['1.1.1.1'] };
    blocked = true;
    assert.throws(() => db.commitPage('fixture', [event], { newScan: true, scan: null }), /critical/);
    assert.equal(db.state('fixture'), null);
    blocked = false;
    db.commitPage('fixture', [event], { newScan: true, scan: null });
    const { id } = db.pending()[0];
    blocked = true;
    assert.throws(() => db.complete(id), /critical/);
    assert.equal(db.pending().length, 1);
    blocked = false;
    assert.equal(db.complete(id), true);
  } finally { db.close(); }
});

test('resource routes reject a cross-origin mutation and sit behind session authentication', () => {
  const routes = new Map();
  const app = {
    get(url, ...handlers) { routes.set(url, handlers); },
    post(url, ...handlers) { routes.set(url, handlers); }
  };
  const source = fs.readFileSync(new URL('../server/resource-routes.js', import.meta.url), 'utf8')
    .replace(/^import .*\r?\n/gm, '').replace('export function', 'function');
  const register = vm.runInNewContext(source + '\nregisterResourceRoutes', {
    URL, express: { json() { return (req, res, next) => next(); } }
  });
  register(app, new ResourceSettings(createStore(null), auth));
  const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  let advanced = false;
  routes.get('/api/resources/apply')[0]({ headers: {
    origin: 'https://attacker.invalid', host: 'atlas.local'
  }, host: 'atlas.local' }, response, () => { advanced = true; });
  assert.equal(response.code, 403);
  assert.equal(advanced, false);
  const server = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert(server.indexOf('app.use(auth.require)') < server.indexOf('registerResourceRoutes(app'));
});
