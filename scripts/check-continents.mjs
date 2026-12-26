import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AnalyticsStore } from '../server/analytics-store.js';
import { ContinentRollups } from '../server/continent-rollups.js';
import { Collector } from '../server/collector.js';
import { DNSPoller } from '../server/dns-poller.js';
import { registerContinentRoutes } from '../server/geography-routes.js';

const MIN = 60_000, start = Date.UTC(2026, 11, 12, 12);
const state = (mode = 'live') => ({ newScan: true, scan: null, coverageWindow: { mode } });
const event = (id, count = 1, at = start) => ({
  timestamp: new Date(at), timestampRaw: new Date(at).toISOString(), domain: id + '.example',
  client: 'fixture', type: 'A', answer: Array.from({ length: count }, (_, n) => '192.0.2.' + (n + 1))
});
const lookup = (countryCode, i = 0) => ({ ip: '192.0.2.' + (i + 1),
  destination: { countryCode, country: countryCode || 'France', geoSource: 'MMDB-fixture' } });

function fixture(t, { enabled = true, pressure, maxPending = 100 } = {}) {
  const dir = fs.mkdtempSync(path.resolve('work-test-continents-'));
  const file = path.join(dir, 'continents.sqlite');
  let now = start;
  const f = { file, tick(minutes = 1) { now += minutes * MIN; },
    open() {
      f.store = new AnalyticsStore(path.join(dir, 'analytics.sqlite'), { maxPending });
      if (enabled) f.store.continents = new ContinentRollups(file, {
        now: () => now, maxPending, instance: 'default', storageHealth: pressure
      });
    },
    put(entries, mode, instance = 'default') { return f.store.commitPage(instance, entries, state(mode)); },
    read(window = '24h') { return f.store.continents.snapshot(window); }
  };
  t.after(() => {
    f.store.close();
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  });
  f.open();
  return f;
}

test('live only, observed IPs, distinct continents and territories, explicit partial unknowns', t => {
  const f = fixture(t);
  const items = [event('multi', 3), event('europe', 2), event('mixed', 2), event('missing'),
    event('no-ip', 0), event('unmatched'), event('name'), { ...event('blocked'), filtered: true }, event('inferred')];
  assert.equal(f.put(items), items.length);
  assert.equal(f.put(items), 0);
  for (const mode of ['unknown', 'backfill']) f.put([event(mode)], mode);
  f.put([event('different')], 'live', 'other');
  f.put([event('early', 1, start - 1)]);
  const noSource = lookup('FR');
  delete noSource.destination.geoSource;
  const sets = [['FR', 'fr', 'JP'].map(lookup), ['FR', 'IT'].map(lookup), ['JP', 'ZZ'].map(lookup),
    [noSource], [], [lookup('DE', 3)], [lookup(null)]];
  const results = f.store.pending().map(({ id }, index) => ({
    id, lookups: sets[index] ?? [lookup('US')], inferred: index === 8
  }));
  f.store.completeBatch(results);
  assert.deepEqual(f.store.completeBatch(results), []);
  assert.equal(f.read().totalHits, 0);
  f.tick();
  const report = f.read();
  assert.equal(report.totalHits, 4);
  assert.equal(report.observedQueries, 7);
  assert.equal(report.unknownQueries, 5);
  assert.equal(report.unobservedQueries, null);
  assert.equal(report.coverage, 'partial');
  assert.deepEqual(report.rows, [
    { code: '142', hits: 2, territories: [{ code: 'JP', hits: 2 }] },
    { code: '150', hits: 2, territories: [{ code: 'FR', hits: 2 }, { code: 'IT', hits: 1 }] }
  ]);
  assert.equal(f.store.continents.pending.size, 0);
  assert.equal(f.read(), report);
  assert.equal(f.read('7d').totalHits, 4);
  assert.throws(() => f.read('30d'));
});

test('rollback, retry and restart do not replay pending IDs or double count committed enrichment', t => {
  const f = fixture(t, { maxPending: 2 });
  assert.throws(() => f.put([event(1), event(2), event(3)]), /budget/);
  assert.equal(f.store.continents.pending.size, 0);
  f.put([event(1), event(2)]);
  const [{ id }, other] = f.store.pending();
  f.store.db.exec("CREATE TRIGGER fail BEFORE UPDATE ON dns_events BEGIN SELECT RAISE(ABORT,'rollback'); END");
  assert.throws(() => f.store.complete(id, [lookup('JP')]), /rollback/);
  f.store.db.exec('DROP TRIGGER fail');
  assert.equal(f.store.complete(id, [lookup('JP')]), true);
  f.store.close();
  f.open();
  assert.equal(f.store.complete(other.id, [lookup('FR')]), true);
  assert.equal(f.store.complete(id, [lookup('JP')]), false);
  f.put([event(3)]);
  f.store.complete(f.store.pending()[0].id, [lookup('JP')]);
  f.tick();
  assert.equal(f.read().totalHits, 2);
  assert.equal(f.read().rows[0].code, '142');
  assert.equal(f.store.snapshot(start).countriesReached, 2);
  assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='region_minutes'").get().n, 0);
});

test('pressure, late batches and failed sidecar writes leave M0 committed and label gaps', t => {
  let state = 'healthy';
  const f = fixture(t, { pressure: { sample: () => ({ state }) } });
  f.put([event('pressure'), event('write'), event('late')]);
  const [a, b, c] = f.store.pending();
  state = 'degraded';
  assert(f.store.complete(a.id, [lookup('FR')]));
  state = 'healthy';
  assert(f.store.complete(b.id, [lookup('FR')]));
  f.store.continents.db.exec('PRAGMA query_only=ON');
  f.tick(3);
  assert(f.store.complete(c.id, [lookup('JP')]));
  assert.equal(f.store.pendingEvents, 0);
  assert.equal(f.store.snapshot(start).topCountryHits, 2);
  assert.equal(f.read().storageErrorSinceStart, true);
  assert.equal(f.read().skippedSinceStart, 3);
  assert.equal(f.read().totalHits, 0);
});

test('bounded slots, answer cap, indexed closed windows, no raw dependency even after ledger removal', t => {
  const f = fixture(t);
  f.put([event('many', 65)]);
  f.store.complete(1, Array.from({ length: 65 }, (_, i) => lookup(i === 64 ? 'IT' : 'JP', i)));
  f.tick();
  assert.equal(f.read().unknownQueries, 1);
  assert.equal(f.read().totalHits, 1);
  f.store.continents.flush();
  const { db, range } = f.store.continents;
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + range.sourceSQL).all(0, 10080, 'default');
  assert.match(plan[0].detail, /SEARCH region_minutes USING INDEX/);
  f.store.db.exec('DROP TABLE dns_answers; DROP TABLE dns_events');
  f.tick(1440);
  assert.equal(f.read().totalHits, 0);
  assert.equal(f.read('7d').totalHits, 1);
  f.tick(8640);
  assert.equal(f.read('7d').totalHits, 0);
  assert.equal(f.store.continents.cache.size, 2);
  const p = f.store.continents;
  p.admit([99]);
  p.record([{ id: 99, observed: new Set(), answers: [], timestamp: start + 10081 * MIN }]);
  p.flush();
  assert.equal(db.prepare('SELECT count(*) n FROM region_minutes').get().n, 1);
});

test('collector and DNSPoller off/on use identical pages, lookups, no resolution, Homepage and country rollups', async t => {
  async function run(enabled) {
    const f = fixture(t, { enabled });
    let requests = 0, lookups = 0, resolutions = 0;
    const client = {
      async getQueryLogPage() { requests++; return { entries: requests === 1 ? [] : [event('live', 3)], oldest: '' }; },
      async resolveCNAME() { resolutions++; return []; }
    };
    const geo = { getSource: () => ({}), async lookup(ip) {
      lookups++;
      return lookup(ip.endsWith('3') ? 'JP' : 'FR').destination;
    } };
    const collector = new Collector(client, f.store);
    const poller = new DNSPoller(client, geo, { inferDnsAnswers: false }, null, collector, f.store);
    await collector.poll(start);
    await collector.poll(start + 1000);
    await poller.drainEnrichment();
    f.tick();
    if (enabled) assert.equal(f.read().totalHits, 2);
    else assert.equal(fs.existsSync(f.file), false);
    return { requests, lookups, resolutions, homepage: f.store.snapshot(start),
      countries: f.store.db.prepare('SELECT * FROM country_rollups ORDER BY country').all() };
  }
  const off = await run(false);
  assert.deepEqual([off.requests, off.lookups, off.resolutions], [2, 3, 0]);
  assert.deepEqual(await run(true), off);
});

test('capability HEAD never reads, invalid queries fail early, projection read failures return 503', () => {
  function router(projection) {
    const routes = {};
    registerContinentRoutes({ head: (_, fn) => { routes.head = fn; }, get: (_, fn) => { routes.get = fn; } }, projection);
    return (verb, query = {}) => {
      let code = 200;
      const res = { set() { return res; }, status(c) { code = c; return res; }, end() {}, json() {} };
      routes[verb]({ query }, res);
      return code;
    };
  }
  const off = router();
  assert.equal(off('get'), 404);
  assert.equal(off('head'), 404);
  let reads = 0;
  const on = router({ snapshot() { reads++; throw Error('private error'); } });
  assert.equal(on('head'), 204);
  for (const query of [{window: '1h'}, {window: ['7d']}, {raw: 1}]) assert.equal(on('get', query), 400);
  assert.equal(reads, 0);
  assert.equal(on('get'), 503);
  assert.equal(reads, 1);
});

test('closed idle minutes persist, late arrivals merge once, and repeated ticks do not write', t => {
  const f = fixture(t);
  const p = f.store.continents;
  f.put([event('a'), event('b')]);
  const [a, b] = f.store.pending();
  f.store.complete(a.id, [lookup('DE')]);
  f.tick();
  p.flushClosed();
  const writes = () => p.db.prepare('SELECT total_changes() n').get().n;
  assert.equal(writes(), 1);
  f.store.complete(b.id, [lookup('DE')]);
  for (let n = 0; n < 100; n++) p.flushClosed();
  assert.equal(writes(), 1);
  assert.equal(f.read().totalHits, 2);
  f.tick();
  p.flushClosed();
  assert.equal(writes(), 2);
  f.store.close();
  f.open();
  assert.equal(f.read().totalHits, 2);
});

test('pruning pending rows cannot admit a reused ID from backfill', t => {
  const f = fixture(t);
  f.put([event('live')]);
  f.tick(2881);
  assert.equal(f.store.prune({ rawDays: 1, rollupDays: 7, pruningEnabled: true }, start + 2881 * MIN).raw, 1);
  assert.equal(f.store.continents.pending.size, 0);
  f.put([event('catchup', 1, start + 2881 * MIN)], 'backfill');
  f.store.complete(1, [lookup('FR')]);
  f.tick();
  assert.equal(f.read().totalHits, 0);
});

test('oversized interval fails closed and retries only on the next minute, isolated by instance', t => {
  const f = fixture(t);
  const p = f.store.continents;
  const minute = start / MIN;
  const counts = JSON.stringify({ queries: 1, unknown: 1, territories: {}, regions: {} }).padEnd(8192);
  p.db.exec('BEGIN');
  for (let n = 1; n <= 513; n++) p.write.run(n, minute - n, 'default', counts);
  p.write.run(514, minute - 514, 'other', counts);
  p.db.exec('COMMIT');
  assert.equal(f.read(), null);
  p.db.exec('DELETE FROM region_minutes WHERE slot = 1');
  assert.equal(f.read(), null);
  f.tick();
  assert.equal(f.read().observedQueries, 512);
});
