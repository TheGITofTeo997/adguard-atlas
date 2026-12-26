import test from 'node:test';
import assert from 'node:assert/strict';
import AdGuardClient from '../server/adguard-client.js';

function fixture(t) {
  let now = 0;
  const client = new AdGuardClient('http://fixture.invalid', 'fixture', 'password', { clock: () => now });
  const upcoming = [];
  let fallback = () => { throw new Error('Unplanned mocked request'); };
  const fetch = t.mock.method(globalThis, 'fetch', (...args) => (upcoming.shift() ?? fallback)(...args));
  const delay = t.mock.method(client, '_delay', async () => {});
  return { client, fetch, delay, advance: ms => { now += ms; },
    next: response => upcoming.push(() => response), custom: attempt => upcoming.push(attempt),
    use: attempt => { fallback = attempt; } };
}
const ok = data => Response.json(data);
const unavailable = () => new Response(null, { status: 503 });
const queued = { code: 'ATLAS_UPSTREAM_CIRCUIT_OPEN' };
const count = spy => spy.mock.callCount();
function match(actual, expected) {
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, key);
}

test('healthy legacy/continuous/stats keep authenticated API requests and do not probe', async t => {
  const { client, fetch, delay, next } = fixture(t);
  const cursor = '2026-11-27T11:59:59.000000001Z';
  next(ok({ data: [] }));
  next(ok({ data: [], oldest: cursor }));
  next(ok({ num_dns_queries: 7 }));
  assert.deepEqual(await client.getQueryLog(), []);
  assert.deepEqual(await client.getQueryLogPage({ olderThan: cursor, limit: 3 }), { entries: [], oldest: cursor });
  assert.equal((await client.getStats()).numDnsQueries, 7);
  assert.equal(count(fetch), 3);
  const [url, options] = fetch.mock.calls[1].arguments;
  assert.equal(new URL(url).searchParams.get('older_than'), cursor);
  assert.equal(new URL(url).searchParams.get('limit'), '3');
  assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('fixture:password').toString('base64'));
  match(client.circuitStatus().queryLog, { state: 'closed', consecutiveFailures: 0 });
  assert.equal(count(delay), 0);
});

test('both polling modes share querylog cooldown; stats stay independent and only one probe runs', async t => {
  const { client, fetch, delay, advance, use, custom, next } = fixture(t);
  use(async url => new URL(url).pathname.endsWith('/stats') ? ok({ num_dns_queries: 11 }) : unavailable());
  await assert.rejects(client.getQueryLogPage(), { status: 503 });
  assert.equal(count(fetch), 3);
  assert.equal(count(delay), 2);
  match(client.circuitStatus().queryLog, { state: 'open', retryAfterMs: 5000, consecutiveFailures: 3 });
  assert.equal((await client.getStats()).numDnsQueries, 11);
  for (let tick = 0; tick < 4; tick++) {
    advance(1000);
    await assert.rejects(client.getQueryLog(), queued);
  }
  assert.equal(count(fetch), 4);
  advance(1000);
  let resolve;
  custom(() => new Promise(done => { resolve = done; }));
  const probe = client.getQueryLog();
  await assert.rejects(client.getQueryLogPage(), queued);
  match(client.circuitStatus().queryLog, { state: 'half-open', inFlight: true });
  assert.equal(count(fetch), 5);
  resolve(ok({ data: [] }));
  assert.deepEqual(await probe, []);
  assert.deepEqual(client.circuitStatus().queryLog, { state: 'closed', retryAfterMs: null, inFlight: false,
    consecutiveFailures: 0, lastFailure: null });
  next(ok({ data: [] }));
  assert.deepEqual(await client.getQueryLogPage(), { entries: [], oldest: null });
});

test('transport outage reopens after one failed half-open probe with a longer cooldown', async t => {
  const { client, fetch, delay, advance, use } = fixture(t);
  use(async () => { throw new TypeError('fixture upstream offline'); });
  await assert.rejects(client.getQueryLogPage(), /fixture upstream offline/);
  advance(5000);
  await assert.rejects(client.getQueryLogPage(), /fixture upstream offline/);
  assert.equal(count(fetch), 4);
  assert.equal(count(delay), 2);
  match(client.circuitStatus().queryLog, { state: 'open', retryAfterMs: 10000 });
});

for (const status of [401, 403]) test(`HTTP ${status} pauses immediately without retrying credentials in a burst`, async t => {
  const { client, fetch, delay, advance, next } = fixture(t);
  next(new Response(null, { status }));
  await assert.rejects(client.getQueryLog(), { status, retryable: false });
  match(client.circuitStatus().queryLog, { state: 'open', lastFailure: 'auth' });
  await assert.rejects(client.getQueryLogPage(), queued);
  assert.equal(count(delay), 0);
  assert.equal(count(fetch), 1);
  advance(5000);
  next(ok({ data: [] }));
  assert.deepEqual(await client.getQueryLog(), []);
});

for (const [status, retryAfter, expected] of [[429,'12',12000],[503,'99999',300000]]) {
  test(`HTTP ${status} honors bounded Retry-After`, async t => {
    const { client, fetch, delay, advance, next } = fixture(t);
    next(new Response(null, { status, headers: { 'Retry-After': retryAfter } }));
    await assert.rejects(client.getStats(), { status });
    assert.equal(count(delay), 0);
    match(client.circuitStatus().stats, { state: 'open', retryAfterMs: expected });
    advance(expected - 1);
    await assert.rejects(client.getStats(), { ...queued, retryAfterMs: 1 });
    assert.equal(count(fetch), 1);
    advance(1);
    next(ok({}));
    assert.equal((await client.getStats()).numDnsQueries, 0);
  });
}

test('slow stats requests do not stack, and permanent 4xx responses do not retry', async t => {
  const { client, fetch, delay, custom } = fixture(t);
  let resolve;
  custom(() => new Promise(done => { resolve = done; }));
  const first = client.getStats();
  await assert.rejects(client.getStats(), { code: 'ATLAS_UPSTREAM_BUSY' });
  assert.equal(count(fetch), 1);
  resolve(new Response(null, { status: 400 }));
  await assert.rejects(first, { status: 400, retryable: false });
  assert.equal(count(delay), 0);
  match(client.circuitStatus().stats, { state: 'closed', consecutiveFailures: 1 });
});

test('malformed success bodies do not report empty query coverage', async t => {
  const { client, fetch, use } = fixture(t);
  use(async () => ok({ data: null }));
  await assert.rejects(client.getQueryLog(), /Invalid AdGuard query log response/);
  match(client.circuitStatus().queryLog, { state: 'open' });
  assert.equal(count(fetch), 3);
});

test('testConnection stays boolean and cannot close the querylog circuit', async t => {
  const { client, fetch, next } = fixture(t);
  next(new Response(null, { status: 401 }));
  next(ok({}));
  await assert.rejects(client.getQueryLog(), { status: 401 });
  assert.equal(await client.testConnection(), true);
  match(client.circuitStatus().queryLog, { state: 'open' });
  match(client.circuitStatus().status, { state: 'closed' });
  next(new Response(null, { status: 403 }));
  assert.equal(await client.testConnection(), false);
  assert.equal(await client.testConnection(), false);
  assert.equal(count(fetch), 3);
});
