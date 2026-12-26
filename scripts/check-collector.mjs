import { DNSPoller as Poller } from '../server/dns-poller.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../server/analytics-store.js';
import { Collector } from '../server/collector.js';
import AdGuardClient from '../server/adguard-client.js';

const epoch = Date.parse('2026-11-27T12:00:00Z');
function entry(offset = 0, extra = {}) {
  const timestamp = new Date(epoch + offset);
  return { timestamp, timestampRaw: timestamp.toISOString(), client: '192.168.1.2',
    domain: 'fixture.example', type: 'A', answer: ['1.1.1.1'], ...extra };
}
function fixture(t) {
  const root = path.resolve('work-test-collector');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  const file = path.join(dir, 'analytics.sqlite');
  const store = new AnalyticsStore(file);
  t.after(() => {
    try { store.close(); } catch { /* test may reopen explicitly */ }
    if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid test directory');
    fs.rmSync(dir, { recursive: true });
  });
  return { store, file };
}

test('persists a partially read scan across restart and preserves identical queries', async t => {
  const { store, file } = fixture(t);
  const pages = [
    { entries: [entry(0), entry(0)], oldest: 'opaque:nanosecond:cursor' },
    { entries: [entry(-3000)], oldest: 'end' }
  ];
  const cursors = [];
  const client = { async getQueryLogPage(options) { cursors.push(options.olderThan); return pages.shift(); } };
  const first = new Collector(client, store, { pageSize: 2, pagesPerPoll: 1 });
  await first.poll(epoch);
  assert.equal(store.counts().events, 2);
  assert.equal(store.state('default').watermark, null);
  assert.equal(store.state('default').scan.cursor, 'opaque:nanosecond:cursor');
  store.close();
  const reopened = new AnalyticsStore(file);
  try {
    await new Collector(client, reopened, { pageSize: 2, pagesPerPoll: 1 }).poll(epoch + 100);
    assert.deepEqual(cursors, [null, 'opaque:nanosecond:cursor']);
    assert.equal(reopened.state('default').scan, null);
    assert.equal(reopened.state('default').watermark, epoch);
    const overlap = new Collector({ async getQueryLogPage() {
      return { entries: [entry(), entry()], oldest: null };
    } }, reopened);
    await overlap.poll(epoch + 500);
    assert.equal(reopened.counts().events, 2);
    assert.equal(reopened.pending()[0].entry.timestampRaw, entry().timestampRaw);
  } finally { reopened.close(); }
});

test('retains distinct sub-millisecond events and all observed answers', async t => {
  const { store } = fixture(t);
  const client = new AdGuardClient('http://fixture.invalid', 'a', 'b');
  const times = ['2026-11-27T12:00:00.000000001Z', '2026-11-27T12:00:00.000000002Z'];
  let requested;
  client._fetchWithRetry = async url => {
    requested = new URL(url);
    return { data: times.map(time => ({ time, question: { name: 'fixture.example', type: 'A' },
      answer: [1, 2, 3, 4].map(n => ({ type: 'A', value: `1.1.1.${n}` })) })), oldest: '' };
  };
  await new Collector(client, store).poll(epoch);
  assert.equal(store.counts().events, 2);
  assert.equal(store.pending()[0].entry.answer.length, 4);
  assert.equal(requested.searchParams.get('limit'), '500');
  await client.getQueryLogPage({ olderThan: times[0], limit: 2 });
  assert.equal(requested.searchParams.get('older_than'), times[0]);
});

test('write failure rolls back events, multiplicity and checkpoint together', t => {
  const { store } = fixture(t);
  store.db.exec("CREATE TRIGGER fail_second BEFORE INSERT ON dns_events WHEN NEW.occurrence=2 BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END;");
  assert.throws(() => store.commitPage('default', [entry(), entry()], {
    newScan: true, watermark: epoch, scan: null
  }), /simulated disk failure/);
  assert.equal(store.counts().events, 0);
  assert.equal(store.state('default'), null);
  assert.equal(store.db.prepare('SELECT count(*) n FROM scan_counts').get().n, 0);
});

test('an unavailable GeoIP consumer leaves persisted events pending for retry', async t => {
  const { store } = fixture(t);
  await new Collector({ async getQueryLogPage() {
    return { entries: [entry()], oldest: null };
  } }, store).poll(epoch);
  assert.equal(store.pending().length, 1);
  store.complete(store.pending()[0].id);
  assert.equal(store.pending().length, 0);
  assert.equal(store.counts().events, 1);
});

test('overlapping polls share one upstream request and obey page budget', async t => {
  const { store } = fixture(t);
  let calls = 0;
  let release;
  const client = { async getQueryLogPage() {
    calls++;
    await new Promise(resolve => { release = resolve; });
    return { entries: [entry()], oldest: 'next' };
  } };
  const collector = new Collector(client, store, { pagesPerPoll: 1 });
  const running = collector.poll(epoch);
  assert.equal((await collector.poll(epoch)).busy, true);
  release();
  await running;
  assert.equal(calls, 1);
  assert.equal(store.state('default').scan.pages, 1);
});

test('failed fetch and stuck cursor preserve last successfully committed position', async t => {
  const { store } = fixture(t);
  const collector = new Collector({ async getQueryLogPage() {
    return { entries: [entry()], oldest: 'same' };
  } }, store, { pagesPerPoll: 1 });
  await collector.poll(epoch);
  const saved = store.state('default');
  await assert.rejects(collector.poll(epoch + 1), /did not advance/);
  assert.deepEqual(store.state('default'), saved);
  collector.client = { async getQueryLogPage() { throw new Error('upstream unavailable'); } };
  await assert.rejects(collector.poll(epoch + 2), /unavailable/);
  assert.deepEqual(store.state('default'), saved);
});

test('records recovery outside the backfill budget and isolates instances', async t => {
  const { store } = fixture(t);
  store.commitPage('default', [], { watermark: epoch - 10000, scan: null });
  const client = { async getQueryLogPage() { return { entries: [entry()], oldest: null }; } };
  await new Collector(client, store, { backfillMs: 5000 }).poll(epoch);
  assert.equal(store.state('default').gaps[0].reason, 'backfill-budget');
  await new Collector(client, store, { instance: 'other' }).poll(epoch);
  assert.equal(store.counts().events, 2);
});

test('pending and event budgets stop collection before committing a partial page', t => {
  const { store } = fixture(t);
  store.maxPending = 1;
  assert.throws(() => store.commitPage('default', [entry(), entry()], {
    newScan: true, watermark: epoch, scan: null
  }), /storage budget reached/);
  assert.equal(store.counts().events, 0);
  assert.equal(store.state('default'), null);
  store.maxPending = 10;
  store.maxEvents = 1;
  assert.throws(() => store.commitPage('default', [entry(), entry()], {
    newScan: true, watermark: epoch, scan: null
  }), /storage budget reached/);
  assert.equal(store.counts().events, 0);
});

test('one query with three IPs creates two country hits and survives reopen and retries', t => {
  const { store, file } = fixture(t);
  const event = entry(0, { answer: ['1.1.1.1', '8.8.8.8', '9.9.9.9'] });
  const state = { newScan: true, watermark: epoch, scan: null };
  store.commitPage('default', [event], state);
  const { id } = store.pending()[0];
  const lookups = [
    { ip: '1.1.1.1', destination: { country: 'Italy' } },
    { ip: '8.8.8.8', destination: { country: 'Italy' } },
    { ip: '9.9.9.9', destination: { country: 'France' } }
  ];
  assert.equal(store.complete(id, lookups), true);
  assert.equal(store.complete(id, lookups), false);
  store.commitPage('default', [event], state);
  assert.equal(store.counts().events, 1);
  assert.equal(store.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 1);
  assert.equal(store.db.prepare('SELECT sum(hits) n FROM country_rollups').get().n, 2);
  store.close();
  const reopened = new AnalyticsStore(file);
  try {
    assert.deepEqual(reopened.snapshot(epoch), {
      topCountry: 'France', topCountryHits: 1, countriesReached: 2, windowMinutes: 15
    });
    assert.equal(reopened.snapshot(epoch + 14 * 60000).countriesReached, 2);
    assert.equal(reopened.snapshot(epoch + 15 * 60000).countriesReached, 0);
    assert.equal(reopened.pending().length, 0);
  } finally { reopened.close(); }
});

test('country rollups exclude inferred, blocked, unknown and unobserved addresses', t => {
  const { store } = fixture(t);
  store.commitPage('default', [entry(0, { filtered: true }), entry(1), entry(2), entry(3)], {
    newScan: true, watermark: epoch, scan: null
  });
  const pending = store.pending();
  store.complete(pending[0].id, [{ ip: '1.1.1.1', destination: { country: 'Italy' } }]);
  store.complete(pending[1].id, [{ ip: '1.1.1.1', destination: { country: 'Italy' } }], true);
  store.complete(pending[2].id, [{ ip: '1.1.1.1', destination: { country: 'Unknown' } }]);
  store.complete(pending[3].id, [{ ip: '9.9.9.9', destination: { country: 'Italy' } }]);
  assert.equal(store.snapshot(epoch).countriesReached, 0);
  const totals = store.db.prepare('SELECT sum(queries) queries,sum(blocked) blocked FROM query_rollups').get();
  assert.deepEqual({ ...totals }, { queries: 4, blocked: 1 });
});

test('failure after creating country hits rolls back enrichment and all aggregates', t => {
  const { store } = fixture(t);
  store.commitPage('default', [entry()], { newScan: true, watermark: epoch, scan: null });
  const { id } = store.pending()[0];
  store.db.exec("CREATE TRIGGER fail_enrich BEFORE UPDATE OF enriched ON dns_events BEGIN SELECT RAISE(ABORT,'write interrupted'); END;");
  const lookups = [{ ip: '1.1.1.1', destination: { country: 'Italy' } }];
  assert.throws(() => store.complete(id, lookups), /write interrupted/);
  assert.equal(store.snapshot(epoch).topCountryHits, 0);
  assert.equal(store.pending().length, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM dns_answers').get().n, 0);
  store.db.exec('DROP TRIGGER fail_enrich');
  assert.equal(store.complete(id, lookups), true);
  assert.equal(store.snapshot(epoch).topCountryHits, 1);
});

test('schema v1 migrates atomically, preserving raw events and completed status', t => {
  const { store, file } = fixture(t);
  store.commitPage('default', [entry(0, { cached: true, status: 'NXDOMAIN' })], {
    newScan: true, watermark: epoch, scan: null
  });
  store.complete(store.pending()[0].id);
  // Restore the v1 layout emitted by the previous M0 preview.
  store.db.exec('DROP TABLE dns_answers; DROP TABLE query_rollups; DROP TABLE country_rollups; DROP TABLE analytics_metadata; PRAGMA user_version=1;');
  store.close();
  const migrated = new AnalyticsStore(file);
  try {
    const backup = new DatabaseSync(migrated.migrationBackup, { readOnly: true });
    try {
      assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1);
      assert.equal(backup.prepare('SELECT count(*) n FROM dns_events').get().n, 1);
    } finally { backup.close(); }
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(migrated.counts().events, 1);
    assert.equal(migrated.pending().length, 0);
    const totals = migrated.db.prepare('SELECT queries,cached,nxdomain FROM query_rollups').get();
    assert.deepEqual({ ...totals }, { queries: 1, cached: 1, nxdomain: 1 });
    assert.equal(migrated.snapshot(epoch).countriesReached, 0);
  } finally { migrated.close(); }
  const future = new DatabaseSync(file);
  future.exec('PRAGMA user_version=4;');
  future.close();
  assert.throws(() => new AnalyticsStore(file), /newer than/);
});

test('live consumer commits country rollups before broadcasting an event', async t => {
  const { store } = fixture(t);
  const timestamp = new Date();
  store.commitPage('default', [{ ...entry(), timestamp, timestampRaw: timestamp.toISOString() }], {
    newScan: true, watermark: Number(timestamp), scan: null
  });
  const poller = new Poller({}, {
    getSource() { return {}; }, async lookup() { return { country: 'Italy' }; }
  }, {}, null, {}, store);
  let messages = 0;
  poller.activeConnections.set({ readyState: 1, bufferedAmount: 0, send() {
    assert.equal(store.snapshot().topCountryHits, 1);
    assert.equal(store.pending().length, 0);
    messages++;
  } }, Number(timestamp) - 1);
  await poller.drainEnrichment();
  await poller.drainEnrichment();
  assert.equal(messages, 1);
});

test('a failed migration leaves schema v1 and raw records intact', t => {
  const { store, file } = fixture(t);
  store.commitPage('default', [entry()], { newScan: true, watermark: epoch, scan: null });
  store.db.exec(`DROP TABLE dns_answers; DROP TABLE query_rollups; DROP TABLE country_rollups;
    CREATE TABLE country_rollups (simulate_conflicting_schema TEXT);
    PRAGMA user_version=1;`);
  store.close();
  assert.throws(() => new AnalyticsStore(file), /already exists/);
  const reopened = new DatabaseSync(file);
  try {
    assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(reopened.prepare('SELECT count(*) n FROM dns_events').get().n, 1);
    assert.equal(reopened.prepare("SELECT count(*) n FROM sqlite_master WHERE name='query_rollups'").get().n, 0);
  } finally { reopened.close(); }
});

test('labels first scan unknown and a subsequent continuous scan live without overstating upstream end', async t => {
  const { store } = fixture(t);
  const pages = [
    { entries: [entry(0), entry(-3000)], oldest: 'before-cutoff' },
    { entries: [entry(500), entry(0)], oldest: null }
  ];
  const collector = new Collector({ async getQueryLogPage() { return pages.shift(); } }, store);
  await collector.poll(epoch);
  assert.deepEqual(store.state('default').coverageWindow, {
    mode: 'unknown', status: 'bounded', from: epoch - 2000, to: epoch, stale: null
  });
  await collector.poll(epoch + 1000);
  assert.deepEqual(store.state('default').coverageWindow, {
    mode: 'live', status: 'unknown', from: epoch - 2000, to: epoch + 1000, stale: null
  });
  assert.equal(store.state('default').coverage, 'unverified-upstream-end');
  assert.equal(store.counts().events, 2, 'overlap did not reinsert the initial query');
  assert.equal(store.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 2);
});

test('outage, stale budget and exact resume are visible after reopening SQLite', async t => {
  const { store, file } = fixture(t);
  const options = { pageSize: 2, pagesPerPoll: 1, liveWindowMs: 2000, backfillMs: 5000 };
  const cues = [
    { entries: [entry(0), entry(-3000)], oldest: 'initial-cutoff' },
    new Error('simulated outage'),
    { entries: [entry(19000), entry(16000)], oldest: 'opaque.001Z' },
    { entries: [entry(15001), entry(14999)], oldest: 'historical-end' }
  ];
  const cursors = [];
  const client = { async getQueryLogPage(req) {
    cursors.push(req.olderThan);
    const cue = cues.shift();
    if (cue instanceof Error) throw cue;
    return cue;
  } };
  const first = new Collector(client, store, options);
  await first.poll(epoch);
  const initial = store.state('default');
  await assert.rejects(first.poll(epoch + 1000), /simulated outage/);
  assert.deepEqual(store.state('default'), initial);
  await first.poll(epoch + 20000);
  const window = { mode: 'backfill', status: 'in-progress', from: epoch + 15000, to: epoch + 20000,
    stale: { from: epoch, to: epoch + 15000 } };
  assert.deepEqual(store.state('default').coverageWindow, window);
  store.close();

  const reopened = new AnalyticsStore(file);
  try {
    assert.deepEqual(reopened.state('default').coverageWindow, window);
    await new Collector(client, reopened, options).poll(epoch + 25000);
    assert.deepEqual(cursors, [null, null, null, 'opaque.001Z']);
    const state = reopened.state('default');
    assert.equal(state.watermark, epoch + 20000);
    assert.equal(state.scan, null);
    assert.deepEqual(state.coverageWindow, { ...window, status: 'bounded' });
    assert.deepEqual(state.gaps.at(-1), { ...window.stale, reason: 'backfill-budget' });
    assert.equal(reopened.counts().events, 4);
  } finally { reopened.close(); }
});

test('a short outage forces backfill and does not invent an exceeded-budget gap', async t => {
  const { store } = fixture(t);
  let reject = false;
  const client = { async getQueryLogPage() {
    if (reject) throw new Error('unavailable');
    return { entries: [entry(0), entry(-3000)], oldest: 'old' };
  } };
  const collector = new Collector(client, store);
  await collector.poll(epoch);
  reject = true;
  await assert.rejects(collector.poll(epoch + 300), /unavailable/);
  reject = false;
  await collector.poll(epoch + 600);
  assert.equal(store.state('default').coverageWindow.mode, 'backfill');
  assert.equal(store.state('default').coverageWindow.stale, null);
  assert.deepEqual(store.state('default').gaps, []);
});

test('resume pre-upgrade checkpoint without inventing acquisition mode or changing cursor', async t => {
  const { store } = fixture(t);
  store.commitPage('default', [entry(0)], { newScan: true, watermark: epoch - 1000,
    scan: { started: epoch, cutoff: epoch - 3000, cursor: 'verbatim-v3', pages: 1 } });
  await new Collector({ async getQueryLogPage({ olderThan }) {
    assert.equal(olderThan, 'verbatim-v3');
    return { entries: [entry(-5000)], oldest: null };
  } }, store).poll(epoch + 10);
  assert.deepEqual(store.state('default').coverageWindow, {
    mode: 'unknown', status: 'bounded', from: epoch - 3000, to: epoch, stale: null
  });
  assert.equal(store.counts().events, 1);
});

test('keeps millisecond-sharing nanoseconds distinct through an offset-bearing exclusive cursor', async t => {
  const { store } = fixture(t);
  const client = new AdGuardClient('http://fixture.invalid', 'a', 'b');
  const times = ['2026-11-27T13:30:00.000000003+01:30', '2026-11-27T13:30:00.000000002+01:30',
    '2026-11-27T13:30:00.000000001+01:30', '2026-11-27T13:29:57.000000001+01:30'];
  const cursors = [];
  client._fetchWithRetry = async url => {
    const cursor = new URL(url).searchParams.get('older_than');
    cursors.push(cursor);
    assert.ok(cursor === null || cursor === times[1], 'full timestamp including offset must remain verbatim');
    const page = cursor ? times.slice(2) : times.slice(0, 2);
    return { data: page.map(time => ({ time, question: { name: 'same.fixture', type: 'A' } })),
      oldest: page.at(-1) };
  };
  await new Collector(client, store, { pageSize: 2 }).poll(epoch);
  assert.deepEqual(cursors, [null, times[1]]);
  assert.deepEqual(store.pending().map(({ entry }) => Number(entry.timestamp)), [epoch, epoch, epoch]);
  assert.deepEqual(store.pending().map(({ entry }) => entry.timestampRaw), times.slice(0, 3));
  assert.deepEqual(store.state('default').gaps, []);
  assert.equal(store.state('default').coverageWindow.status, 'bounded');
});

test('exclusive exact tie remains unknown even after a later page crosses the cutoff', async t => {
  const { store } = fixture(t);
  const tied = '2026-11-27T12:00:00.000000001Z';
  const upstream = [entry(0, { timestampRaw: tied }), entry(0, { timestampRaw: tied }),
    entry(0, { timestampRaw: tied }), entry(-3000)];
  const cursors = [];
  const client = { async getQueryLogPage({ olderThan, limit }) {
    cursors.push(olderThan);
    // All timestamps are UTC in this fixture; the strict cursor excludes even ties
    // the client has not seen and cannot count.
    const entries = upstream.filter(item => olderThan === null || Number(item.timestamp) < Date.parse(olderThan))
      .slice(0, limit);
    return { entries, oldest: entries.at(-1)?.timestampRaw ?? null };
  } };
  await new Collector(client, store, { pageSize: 2 }).poll(epoch);
  assert.deepEqual(cursors, [null, tied]);
  assert.equal(store.counts().events, 2);
  const state = store.state('default');
  assert.equal(state.scan, null);
  assert.equal(state.coverageWindow.status, 'unknown');
  assert.deepEqual(state.gaps, [{ from: epoch, to: epoch, timestamp: tied,
    reason: 'timestamp-boundary-unverified', certainty: 'unknown' }]);
});
