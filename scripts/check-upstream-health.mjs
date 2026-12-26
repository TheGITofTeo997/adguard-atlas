import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DNSPoller } from '../server/dns-poller.js';

const deferred = code => Object.assign(new Error('Fixture defer'), { code });
const OPEN = 'ATLAS_UPSTREAM_CIRCUIT_OPEN';
const BUSY = 'ATLAS_UPSTREAM_BUSY';
const start = new Date('2026-12-09T14:00:00Z').valueOf();
const config = { pollInterval: 1000, statsInterval: 2000, maxProcessedIds: 100 };
const settled = () => new Promise(resolve => setImmediate(resolve));

test('skips repeated circuit/busy notices without rewriting actual error timestamps', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const loops = new Map();
  t.mock.method(globalThis, 'setInterval', (callback, ms) => { loops.set(ms, callback); return ms; });
  t.mock.method(globalThis, 'clearInterval', () => {});
  const log = t.mock.method(console, 'error', () => {});
  const messages = [];
  let queryFailure = Object.assign(new Error('fixture raw body with https://fixture.invalid/token'), { status: 503 });
  let statsFailure = null;
  let circuit = 'closed';
  const client = {
    getQueryLog: async () => { if (queryFailure) throw queryFailure; return []; },
    getStats: async () => { if (statsFailure) throw statsFailure; return { numDnsQueries: 14 }; },
    circuitStatus: () => ({ queryLog: { state: circuit } })
  };
  const poller = new DNSPoller(client, {}, config);
  t.after(() => poller.shutdown());
  assert.equal(poller.upstreamSnapshot().state, 'idle');
  poller.addConnection({ readyState: 1, send: value => messages.push(JSON.parse(value)), close() {} });
  poller.startPolling();
  assert.equal(poller.upstreamSnapshot().state, 'starting');
  await settled();
  const firstFailure = poller.lastPollFailure;
  assert.equal(firstFailure, new Date(start).toISOString());
  assert.equal(poller.upstreamSnapshot().state, 'degraded');
  assert.equal(poller.lastPollSuccess, null);
  assert.equal(poller.lastStatsSuccess, firstFailure);
  assert.deepEqual(log.mock.calls[0].arguments, ['Error in DNS polling:', 'AdGuard HTTP 503']);

  circuit = 'open';
  queryFailure = deferred(OPEN);
  statsFailure = deferred(BUSY);
  for (let tick = 1; tick <= 4; tick++) {
    t.mock.timers.setTime(start + tick * 2000);
    await loops.get(config.pollInterval)();
    await loops.get(config.statsInterval)();
  }
  const paused = poller.upstreamSnapshot();
  assert.equal(paused.state, 'degraded');
  assert.equal(paused.polling.queryLog.lastFailure, firstFailure);
  assert.equal(paused.polling.queryLog.circuitDeferrals, 4);
  assert.equal(paused.polling.stats.lastFailure, null);
  assert.equal(paused.polling.stats.busyDeferrals, 4);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(messages.filter(({ type }) => type === 'error').length, 0);

  t.mock.timers.setTime(start + 10_000);
  queryFailure = Object.assign(new Error('fixture probe failed'), { status: 502 });
  statsFailure = new SyntaxError('private fixture payload');
  await loops.get(config.pollInterval)();
  await loops.get(config.statsInterval)();
  assert.deepEqual(log.mock.calls[1].arguments, ['Error in DNS polling:', 'AdGuard HTTP 502']);
  assert.deepEqual(log.mock.calls[2].arguments, ['Error in stats polling:', 'AdGuard returned invalid JSON']);
  assert.equal(poller.lastPollFailure, new Date(start + 10_000).toISOString());
  assert.equal(poller.lastStatsFailure, poller.lastPollFailure);
  assert.equal(messages.filter(({ type }) => type === 'error').length, 1);

  t.mock.timers.setTime(start + 12_000);
  queryFailure = statsFailure = null;
  circuit = 'closed';
  await loops.get(config.pollInterval)();
  await loops.get(config.statsInterval)();
  const ready = poller.upstreamSnapshot();
  assert.equal(ready.state, 'ready');
  assert.equal(ready.polling.queryLog.lastSuccess, new Date(start + 12_000).toISOString());
  assert.equal(ready.polling.stats.lastSuccess, ready.polling.queryLog.lastSuccess);
  assert.equal(ready.polling.queryLog.lastFailure, new Date(start + 10_000).toISOString());
  assert.equal(ready.polling.queryLog.circuitDeferrals, 4);
});

test('system snapshot shows safe circuit metadata and configured budget, not request payloads', () => {
  const client = { maxResponseBytes: 1024, baseUrl: 'https://fixture.invalid',
    authHeader: 'Basic fake-fixture-token',
    circuitStatus: () => ({ queryLog: { state: 'half-open', retryAfterMs: 0, inFlight: true,
      consecutiveFailures: 3, lastFailure: 'http-503', payload: 'private fixture body' },
    stats: { state: 'closed', lastFailure: 'private fixture error' } }) };
  const collector = { pageSize: 500, pagesPerPoll: 2, maxBufferedEvents: 2000,
    maxBufferedBytes: 100_000, flushMs: 2000, backfillMs: 3_600_000, liveWindowMs: 15_000, instance: 'private fixture instance' };
  const poller = new DNSPoller(client, {}, config, null, collector);
  poller.dnsPollingInterval = 1;
  const snapshot = poller.upstreamSnapshot();
  assert.equal(snapshot.state, 'degraded');
  assert.deepEqual(snapshot.circuits.queryLog, { state: 'half-open', retryAfterMs: 0,
    inFlight: true, consecutiveFailures: 3, lastFailure: 'http-503' });
  assert.equal(snapshot.circuits.stats.lastFailure, null);
  assert.deepEqual(snapshot.budget, { maxResponseBytes: 1024, collection: {
    pageSize: 500, pagesPerPoll: 2, maxBufferedEvents: 2000, maxBufferedBytes: 100_000,
    flushMs: 2000, backfillMs: 3_600_000, liveWindowMs: 15_000
  } });
  assert.doesNotMatch(JSON.stringify(snapshot), /fixture|payload|token|instance/);
});

test('upstream state is only on authenticated system health and does not change public liveness', () => {
  const entrypoint = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const publicHealth = entrypoint.indexOf("app.get('/health'");
  const homepage = entrypoint.indexOf("app.get('/api/homepage', createHomepageHandler(homepageToken, analyticsStore || homepageMetrics))");
  const requireAuth = entrypoint.indexOf('app.use(auth.require)');
  const system = entrypoint.indexOf("app.get('/api/v1/system'");
  assert(publicHealth >= 0 && publicHealth < requireAuth && requireAuth < system);
  assert(homepage >= 0 && homepage < requireAuth);
  assert.match(entrypoint.slice(publicHealth, requireAuth), /res\.json\(\{ status: 'ok' \}\)/);
  assert.doesNotMatch(entrypoint.slice(publicHealth, requireAuth), /upstreamSnapshot/);
  assert.match(entrypoint.slice(system), /upstream: poller\.upstreamSnapshot\(\)/);
});
