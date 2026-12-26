import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Collector } from '../server/collector.js';
import { AnalyticsStore } from '../server/analytics-store.js';
import AdGuardClient from '../server/adguard-client.js';

const epoch = Date.parse('2026-11-27T12:00:00Z');
const event = id => ({ timestamp: new Date(epoch + id), timestampRaw: new Date(epoch + id).toISOString(),
  client: 'fixture', domain: `event-${id}.fixture`, type: 'A', answer: ['1.1.1.1'] });
function fixture(t) {
  const root = path.resolve('work-test-batching');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  const file = path.join(dir, 'analytics.sqlite');
  const store = new AnalyticsStore(file);
  t.after(() => {
    try { store.close(); } catch { /* explicitly reopened */ }
    if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid test directory');
    fs.rmSync(dir, { recursive: true });
  });
  const client = { async getQueryLogPage({ olderThan }) {
    return olderThan ? { entries: [event(0), event(-3000)], oldest: 'end' }
      : { entries: [event(2), event(1)], oldest: 'next' };
  } };
  const collector = new Collector(client, store, { pageSize: 2, flushMs: 2000, maxBufferedEvents: 10 });
  return { store, file, collector, client };
}

test('flush cadence durably commits multiple pages and checkpoint in one transaction', async t => {
  const { store, collector } = fixture(t);
  await collector.poll(epoch);
  assert.equal(collector.bufferedEvents, 3);
  assert.equal(store.counts().events, 0);
  assert.equal(store.state('default').coverage, 'initializing');
  assert.equal(collector.flush(epoch + 1999, false), 0);
  assert.equal(collector.flush(epoch + 2000, false), 3);
  assert.equal(store.state('default').watermark, epoch);
  assert.equal(store.counts().events, 3);
  assert.equal(collector.bufferedBytes, 0);
  assert.equal(collector.flush(epoch + 3000), 0);
});

test('failure on a later page preserves the whole buffered batch and previous checkpoint', async t => {
  const { store, collector } = fixture(t);
  await collector.poll(epoch);
  const saved = store.state('default');
  store.db.exec("CREATE TRIGGER fail_page BEFORE INSERT ON dns_events WHEN NEW.payload LIKE '%event-0.fixture%' BEGIN SELECT RAISE(ABORT,'batch failure'); END;");
  assert.throws(() => collector.flush(epoch + 2000), /batch failure/);
  assert.equal(store.counts().events, 0);
  assert.equal(store.eventCount, 0);
  assert.deepEqual(store.state('default'), saved);
  assert.equal(collector.bufferedEvents, 3);
  assert.equal(collector.lastFlushError, 'storage-write-failed');
  store.db.exec('DROP TRIGGER fail_page');
  assert.equal(collector.flush(epoch + 3000), 3);
  assert.equal(collector.lastFlushError, null);
});

test('first-start coverage anchor recovers data after a crash before initial flush', async t => {
  const { store, file, collector, client } = fixture(t);
  await collector.poll(epoch);
  store.close();
  const reopened = new AnalyticsStore(file);
  try {
    const restarted = new Collector(client, reopened, { pageSize: 2, flushMs: 2000 });
    await restarted.poll(epoch + 10000);
    restarted.flush(epoch + 12000);
    assert.equal(reopened.counts().events, 3);
    assert.equal(reopened.state('default').watermark, epoch + 10000);
  } finally { reopened.close(); }
});

test('close waits for an active page then flushes it and refuses new polls', async t => {
  const { store } = fixture(t);
  let release;
  const collector = new Collector({ async getQueryLogPage() {
    await new Promise(resolve => { release = resolve; });
    return { entries: [event(0)], oldest: null };
  } }, store, { flushMs: 2000 });
  const polling = collector.poll(epoch);
  const closing = collector.close();
  release();
  await polling;
  await closing;
  assert.equal(store.counts().events, 1);
  assert.equal(collector.bufferedEvents, 0);
  assert.equal((await collector.poll(epoch + 1)).busy, true);
});

test('flush can run while the next upstream page is pending', async t => {
  const { store } = fixture(t);
  let release;
  let started;
  const secondStarted = new Promise(resolve => { started = resolve; });
  const collector = new Collector({ async getQueryLogPage({ olderThan }) {
    if (!olderThan) return { entries: [event(2), event(1)], oldest: 'next' };
    started();
    await new Promise(resolve => { release = resolve; });
    return { entries: [event(0)], oldest: null };
  } }, store, { pageSize: 2, flushMs: 2000 });
  const poll = collector.poll(epoch);
  await secondStarted;
  assert.equal(collector.flush(epoch + 2000), 2);
  release();
  await poll;
  collector.flush(epoch + 4000);
  assert.equal(store.counts().events, 3);
  assert.equal(store.state('default').scan, null);
});

test('event and byte caps bound the buffer without advancing past rejected data', async t => {
  const { store, client } = fixture(t);
  const collector = new Collector(client, store, { pageSize: 2, flushMs: 2000, maxBufferedEvents: 2 });
  await collector.poll(epoch);
  assert.equal(store.counts().events, 2);
  assert.equal(collector.bufferedEvents, 1);
  const state = store.state('default');
  const oversized = new Collector(client, store, { pageSize: 2, flushMs: 2000, maxBufferedBytes: 10 });
  await assert.rejects(oversized.poll(epoch + 10), /byte budget/);
  assert.deepEqual(store.state('default'), state);
  assert.equal(oversized.bufferedEvents, 0);
});

test('enrichment batch rollback never leaves a partial country total', t => {
  const { store } = fixture(t);
  store.commitPage('default', [event(0), event(1)], { newScan: true, scan: null });
  const [first, second] = store.pending();
  store.db.exec(`CREATE TRIGGER fail_enrich_batch BEFORE UPDATE OF enriched ON dns_events
    WHEN NEW.id=${second.id} BEGIN SELECT RAISE(ABORT,'enrichment failure'); END;`);
  const results = [first, second].map(row => ({ id: row.id,
    lookups: [{ ip: '1.1.1.1', destination: { country: 'Italy' } }] }));
  assert.throws(() => store.completeBatch(results), /enrichment failure/);
  assert.equal(store.pending().length, 2);
  assert.equal(store.snapshot(epoch).topCountryHits, 0);
  store.db.exec('DROP TRIGGER fail_enrich_batch');
  assert.equal(store.completeBatch([...results, results[0]]).length, 2);
  assert.equal(store.snapshot(epoch).topCountryHits, 2);
  assert.equal(store.completeBatch(results).length, 0);
});

test('upstream body limit rejects oversized data without retries', async () => {
  const client = new AdGuardClient('http://fixture.invalid', 'a', 'b', { maxResponseBytes: 1024 });
  let calls = 0;
  client._fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ data: 'x'.repeat(2048) }));
  };
  await assert.rejects(client._fetchWithRetry('http://fixture.invalid'), /byte budget/);
  assert.equal(calls, 1);
});

test('an upstream body that stalls after headers has a bounded read time', async () => {
  const client = new AdGuardClient('http://fixture.invalid', 'a', 'b', { timeout: 30 });
  let canceled = false;
  const response = new Response(new ReadableStream({ cancel() { canceled = true; } }));
  await assert.rejects(client._readJSON(response), /body timeout/);
  assert.equal(canceled, true);
});

test('deadline timer flushes buffered data without waiting for another poll', async t => {
  const { store } = fixture(t);
  const now = Date.now();
  let notify;
  const flushed = new Promise(resolve => { notify = resolve; });
  const collector = new Collector({ async getQueryLogPage() {
    return { entries: [{ ...event(0), timestamp: new Date(now), timestampRaw: new Date(now).toISOString() }], oldest: null };
  } }, store, { flushMs: 30, onFlush: notify });
  await collector.poll(now);
  assert.equal(store.counts().events, 0);
  let timeout;
  try {
    const error = await Promise.race([flushed, new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('flush timer did not run')), 1000);
    })]);
    assert.equal(error, null);
    assert.equal(store.counts().events, 1);
    assert.equal(collector.bufferedEvents, 0);
  } finally { clearTimeout(timeout); await collector.close(); }
});

test('incremental pending count agrees with SQLite after batches, retries and pruning', t => {
  const { store } = fixture(t);
  store.commitPages('default', [
    { entries: [event(0)], state: { newScan: true, scan: { cursor: 'next' } } },
    { entries: [event(1)], state: { scan: null } }
  ]);
  assert.equal(store.pendingEvents, 2);
  const [{ id }] = store.pending();
  store.completeBatch([{ id }, { id }]);
  assert.equal(store.pendingEvents, 1);
  store.prune({ rawDays: 1, rollupDays: 1, pruningEnabled: true }, epoch + 2 * 86400000);
  assert.equal(store.pendingEvents, store.counts().pending);
  assert.equal(store.pendingEvents, 0);
  assert.equal(store.eventCount, 0);
});

test('an ambiguous identical timestamp page boundary is reported with unknown coverage', async t => {
  const { store } = fixture(t);
  const collector = new Collector({ async getQueryLogPage({ olderThan }) {
    return olderThan ? { entries: [], oldest: null } : { entries: [event(0), event(0)], oldest: 'cursor' };
  } }, store, { pageSize: 2 });
  await collector.poll(epoch);
  assert.equal(store.counts().events, 2);
  assert.equal(store.state('default').coverage, 'uncertain-timestamp-boundary');
  assert.equal(store.state('default').gaps[0].reason, 'timestamp-boundary-unverified');
  assert.equal(store.state('default').gaps[0].certainty, 'unknown');
});

test('shutdown durably flushes accepted pages before waiting for a slow request', async t => {
  const { store } = fixture(t);
  let release;
  let ready;
  const secondStarted = new Promise(resolve => { ready = resolve; });
  const collector = new Collector({ async getQueryLogPage({ olderThan }) {
    if (!olderThan) return { entries: [event(2), event(1)], oldest: 'next' };
    ready();
    await new Promise(resolve => { release = resolve; });
    return { entries: [event(0)], oldest: null };
  } }, store, { pageSize: 2, flushMs: 2000 });
  const polling = collector.poll(epoch);
  await secondStarted;
  const closing = collector.close();
  assert.equal(store.counts().events, 2);
  release();
  await polling;
  await closing;
  assert.equal(store.counts().events, 3);
});
