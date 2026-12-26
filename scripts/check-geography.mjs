import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { COUNTRY_RANKING_SQL, createCountryRanking, registerGeographyRoutes } from '../server/geography-routes.js';

const MINUTE = 60_000;
const NOW = 1_000_000;
const CURRENT_FROM = NOW - 1440;
const PREVIOUS_FROM = CURRENT_FROM - 1440;
const INSTANCE = 'fixture-source';
const ROUTE = '/api/v1/geography/countries';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // No raw event/answer tables exist: a raw scan would fail these tests.
  db.exec('CREATE TABLE country_rollups (minute INTEGER NOT NULL, instance TEXT NOT NULL, country TEXT NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY(minute,instance,country));');
  const insert = db.prepare('INSERT INTO country_rollups VALUES (?, ?, ?, ?)');
  let checkpoint = null, now = NOW * MINUTE + 45_000, prepares = 0, reads = 0, states = 0;
  const store = {
    db: { prepare(sql) {
      prepares++;
      const query = db.prepare(sql);
      return { all(params) { reads++; return query.all(params); } };
    } },
    state(instance) { states++; assert.equal(instance, INSTANCE); return checkpoint; }
  };
  return {
    db, store,
    insert: (minute, country, hits, instance = INSTANCE) => insert.run(minute, instance, country, hits),
    ranking: maxRangeRows => createCountryRanking({ analyticsStore: store, instance: INSTANCE, now: () => now, maxRangeRows }),
    counts: () => ({ prepares, reads, states }),
    setCheckpoint: value => { checkpoint = value; },
    nextMinute: () => { now += MINUTE; }
  };
}

test('closed, adjacent UTC windows and full known-country denominators on a read-only DB', t => {
  const f = fixture(t);
  f.insert(CURRENT_FROM, 'Switzerland', 10);
  f.insert(NOW - 1, 'Italy', 10);
  for (let i = 0; i < 21; i++) f.insert(NOW - 1, `Fixture country ${i.toString().padStart(2, '0')}`, 1);
  f.insert(PREVIOUS_FROM, 'Italy', 5);
  f.insert(CURRENT_FROM - 1, 'France', 11); // Previous-only still belongs in its denominator.
  f.insert(NOW, 'Ongoing minute', 888);
  f.insert(PREVIOUS_FROM - 1, 'Older history', 888);
  f.insert(NOW - 1, 'Other instance', 888, 'different-source');
  f.insert(NOW - 1, 'Unknown', 777);
  f.db.exec('PRAGMA query_only = ON');

  const result = f.ranking()('24h');
  assert.equal(result.unit, 'observed-country-hit');
  assert.equal(result.currentMinuteExcluded, true);
  assert.equal(result.unknownHits, null);
  assert.deepEqual(result.current, { fromMs: CURRENT_FROM * MINUTE, toMs: NOW * MINUTE,
    totalHits: 41, coverage: 'partial', knownGapCount: 0 });
  assert.deepEqual(result.previous, { fromMs: PREVIOUS_FROM * MINUTE, toMs: CURRENT_FROM * MINUTE,
    totalHits: 16, coverage: 'unverified', knownGapCount: 0 });
  assert.equal(result.rows.length, 20);
  assert.deepEqual(result.rows.slice(0, 3).map(row => row.country), ['Italy', 'Switzerland', 'Fixture country 00']);
  assert.deepEqual(result.rows[0], { country: 'Italy', currentHits: 10, previousHits: 5,
    currentShare: 10 / 41, previousShare: 5 / 16, deltaHits: 5 });
  assert.equal(result.rows[1].previousShare, 0);
  assert.doesNotMatch(JSON.stringify(result), /fixture-source|different-source|Ongoing minute|Older history/);
});

test('recorded gaps and boundary uncertainty are separate from totals; empty is not proof of no DNS', t => {
  const f = fixture(t);
  f.setCheckpoint({ gaps: [
    { from: CURRENT_FROM * MINUTE, to: CURRENT_FROM * MINUTE, reason: 'sensitive-fixture-reason' },
    { from: (CURRENT_FROM - 2) * MINUTE, to: CURRENT_FROM * MINUTE },
    { from: NOW * MINUTE, to: NOW * MINUTE },
    { from: null, to: NOW * MINUTE }
  ] });
  const result = f.ranking()('24h');
  assert.equal(result.current.coverage, 'gapped');
  assert.equal(result.previous.coverage, 'gapped');
  assert.equal(result.current.knownGapCount, 1);
  assert.equal(result.previous.knownGapCount, 1);
  assert.equal(result.current.totalHits, 0);
  assert.equal(result.previous.totalHits, 0);
  assert.deepEqual(result.rows, []);
  assert.equal(result.unknownHits, null);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-fixture-reason/);
});

test('bounded 7d selection refuses a partial top list and caches both outcomes per minute', t => {
  const f = fixture(t);
  const rank = f.ranking(2);
  f.insert(NOW - 1, 'Italy', 2);
  f.insert(NOW - 2881, 'Switzerland', 10); // Outside both 24h windows but inside 7d.
  f.insert(NOW - 4000, 'France', 10, 'another-instance');
  assert.equal(rank('7d'), null);
  assert.equal(rank('7d'), null); // No repeated scan, even for an over-budget window.
  assert.deepEqual(f.counts(), { prepares: 1, reads: 1, states: 0 });
  assert.deepEqual(rank('24h').rows, [{ country: 'Italy', currentHits: 2, previousHits: 0,
    currentShare: 1, previousShare: null, deltaHits: 2 }]);
  assert.equal(rank('24h').current.totalHits, 2);
  assert.deepEqual(f.counts(), { prepares: 1, reads: 2, states: 1 });
  f.insert(NOW - 1, 'Ireland', 9);
  assert.equal(rank('24h').current.totalHits, 2);
  f.nextMinute();
  assert.equal(rank('24h').current.totalHits, 11);
  assert.deepEqual(f.counts(), { prepares: 1, reads: 3, states: 2 });
  assert.throws(() => rank('1y'), /Invalid geography window/);
});

test('both 7d ranges use the indexed minute and can return previous-window comparisons', t => {
  const f = fixture(t);
  f.insert(NOW - 7 * 1440 + 1, 'Italy', 3);
  f.insert(NOW - 14 * 1440, 'Italy', 4);
  const stats = f.ranking()('7d');
  assert.deepEqual(stats.rows.map(({ currentHits, previousHits, deltaHits }) => [currentHits, previousHits, deltaHits]),
    [[3, 4, -1]]);
  const plan = f.db.prepare('EXPLAIN QUERY PLAN ' + COUNTRY_RANKING_SQL).all(
    { $previousFrom: 1, $currentFrom: 2, $currentTo: 4, $instance: INSTANCE, $scanLimit: 100 }
  ).map(row => row.detail).join('\n');
  assert.match(plan, /SEARCH country_rollups USING INDEX .+\(minute>\? AND minute<\?\)/);
  assert.doesNotMatch(plan, /SCAN country_rollups/);
});

function router(opts) {
  const handlers = {}, order = [];
  const app = {
    head(path, route) { assert.equal(path, ROUTE); order.push('HEAD'); handlers.HEAD = route; },
    get(path, route) { assert.equal(path, ROUTE); order.push('GET'); handlers.GET = route; }
  };
  registerGeographyRoutes(app, opts);
  return { order, call(verb, query) {
    const reply = { code: 200, body: undefined };
    const res = {
      set(header, value) { assert.equal(header, 'Cache-Control'); assert.equal(value, 'no-store'); return res; },
      status(code) { reply.code = code; return res; },
      end() { return res; },
      json(body) { reply.body = body; return res; }
    };
    handlers[verb]({ query }, res);
    return reply;
  } };
}

test('default-off/false/string flags or no continuous store do not read data and HEAD checks no DB', t => {
  const f = fixture(t);
  for (const opts of [{}, { enabled: false }, { enabled: 'true' }, { enabled: true, analyticsStore: null },
    { enabled: true, instance: undefined }]) {
    const app = router({ analyticsStore: f.store, instance: INSTANCE, ...opts });
    assert.deepEqual(app.order, ['HEAD', 'GET']);
    assert.equal(app.call('HEAD').code, 404);
    assert.deepEqual(app.call('GET'), { code: 404, body: { error: 'geography-unavailable' } });
  }
  const enabled = router({ enabled: true, analyticsStore: f.store, instance: INSTANCE });
  assert.deepEqual(enabled.call('HEAD'), { code: 204, body: undefined });
  for (const query of [{ window: '365d' }, { window: ['24h','7d'] }, { window: '7d', ip: 'not-a-filter' }]) {
    assert.deepEqual(enabled.call('GET', query), { code: 400, body: { error: 'invalid-geography-window' } });
  }
  assert.deepEqual(f.counts(), { prepares: 0, reads: 0, states: 0 });
  const data = enabled.call('GET');
  assert.equal(data.code, 200);
  assert.equal(data.body.window, '24h');
  assert.deepEqual(f.counts(), { prepares: 1, reads: 1, states: 1 });
});

test('over-budget route returns only 503 and does not rescan or touch checkpoint for the same minute', t => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW * MINUTE + 45_000 });
  const f = fixture(t);
  f.db.exec('BEGIN');
  for (let i = 0; i < 50_001; i++) f.insert(NOW - 1 - (i % 1440), `Fixture country ${i % 1439}`, 1);
  f.db.exec('COMMIT; PRAGMA query_only = ON');
  const app = router({ enabled: true, analyticsStore: f.store, instance: INSTANCE });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(app.call('GET'), { code: 503, body: { error: 'geography-query-budget' } });
  }
  assert.deepEqual(f.counts(), { prepares: 1, reads: 1, states: 0 });
});

test('route registration follows existing session auth and enables only literal env true', () => {
  const entrypoint = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert(entrypoint.indexOf('app.use(auth.require)') >= 0);
  assert(entrypoint.indexOf('registerGeographyRoutes(app,') > entrypoint.indexOf('app.use(auth.require)'));
  assert.match(entrypoint, /enabled: process\.env\.ATLAS_GEOGRAPHY_ENABLED === 'true'/);
  assert.match(entrypoint, /instance: collector\?\.instance/);
});
