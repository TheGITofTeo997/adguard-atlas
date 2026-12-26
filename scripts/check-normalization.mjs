import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../server/analytics-store.js';
import AdGuardClient from '../server/adguard-client.js';
import { DNSPoller } from '../server/dns-poller.js';

const sql = fs.readFileSync(new URL('../tests/fixtures/analytics-v2.sql', import.meta.url), 'utf8');
const raw = JSON.parse(fs.readFileSync(new URL('../tests/fixtures/normalization-adguard.json', import.meta.url)));
const epoch = Date.parse(raw[0].time);
const minute = Math.floor(epoch / 60000);
const parser = new AdGuardClient('http://fixture.invalid', 'fixture', 'fixture');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-normalization-'));
  t.after(() => {
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  });
  const file = path.join(dir, 'analytics.sqlite');
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
  return { dir, file };
}
function rows(db, table) {
  return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({ ...row }));
}

test('v2 normalization repairs retained metrics, preserving identity, scan counts and cursor', t => {
  const { file } = fixture(t);
  const before = new DatabaseSync(file, { readOnly: true });
  const fingerprints = before.prepare('SELECT id,fingerprint,occurrence,enriched FROM dns_events').all();
  const checkpoints = rows(before, 'checkpoints');
  const counts = rows(before, 'scan_counts');
  before.close();
  const store = new AnalyticsStore(file);
  try {
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.deepEqual(store.db.prepare('SELECT id,fingerprint,occurrence,enriched FROM dns_events').all(), fingerprints);
    assert.deepEqual(rows(store.db, 'checkpoints'), checkpoints);
    assert.deepEqual(rows(store.db, 'scan_counts'), counts);
    assert.deepEqual({ ...store.db.prepare('SELECT queries,blocked FROM query_rollups WHERE minute=?').get(minute) }, { queries: 7, blocked: 2 });
    assert.deepEqual(store.snapshot(epoch), { topCountry: 'Italy', topCountryHits: 4, countriesReached: 1, windowMinutes: 15 });
    assert.equal(store.db.prepare('SELECT count(*) n FROM country_rollups WHERE minute<>?').get(minute).n, 0);
    assert.equal(store.pendingEvents, 1);
    assert.equal(store.pending()[0].entry.filteringCategory, 'rewritten');
    assert.deepEqual(store.normalization, { version: 3, inspected: 8, corrected: 5, unknown: 1, legacyRollupQueriesWithoutRaw: 5 });
    const unknown = JSON.parse(store.db.prepare('SELECT payload FROM dns_events WHERE id=7').get().payload);
    assert.equal(unknown.filtered, true);
    assert.equal(unknown.filteringKnown, false);
    assert.equal(unknown.filteringCategory, 'unknown');
    store.complete(6, [{ ip: '1.1.1.1', destination: { country: 'Italy' } }]);
    assert.equal(store.snapshot(epoch).topCountryHits, 5);
  } finally { store.close(); }
  const again = new AnalyticsStore(file);
  try {
    assert.equal(again.migrationBackup, null);
    assert.equal(again.snapshot(epoch).topCountryHits, 5);
    assert.equal(again.counts().events, 8);
  } finally { again.close(); }
});

test('overlap after upgrade remains idempotent and a third identical occurrence is preserved', t => {
  const { file } = fixture(t);
  const store = new AnalyticsStore(file);
  try {
    const entries = parser.parseQueryLogs(raw, Infinity);
    assert.equal(entries[0].filtered, false);
    assert.equal(entries[0].identityFiltered, true);
    assert.equal(store.commitPage('default', entries, { newScan: true, scan: null, watermark: epoch }), 0);
    assert.equal(store.commitPage('default', [entries[0], entries[0], entries[0]], {
      newScan: true, scan: null, watermark: epoch
    }), 1);
    assert.equal(store.counts().events, 9);
    assert.deepEqual({ ...store.db.prepare('SELECT queries,blocked FROM query_rollups WHERE minute=?').get(minute) }, { queries: 8, blocked: 2 });
  } finally { store.close(); }
});

test('verified backup restores the exact v2 payloads and independent aggregate history', t => {
  const { file, dir } = fixture(t);
  const before = new DatabaseSync(file, { readOnly: true });
  const original = Object.fromEntries(['dns_events','dns_answers','query_rollups','country_rollups','checkpoints','scan_counts']
    .map(table => [table, rows(before, table)]));
  before.close();
  const store = new AnalyticsStore(file);
  const backup = store.migrationBackup;
  store.close();
  const restoredFile = path.join(dir, 'restored-v2.sqlite');
  fs.copyFileSync(backup, restoredFile);
  const restored = new DatabaseSync(restoredFile);
  try {
    assert.equal(restored.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(restored.prepare('PRAGMA user_version').get().user_version, 2);
    for (const [table, expected] of Object.entries(original)) assert.deepEqual(rows(restored, table), expected);
    // The original v2 INSERT OR IGNORE path can still open and deduplicate the
    // old fingerprint after the backup has been restored.
    const event = original.dns_events[0];
    assert.equal(restored.prepare(`INSERT OR IGNORE INTO dns_events
      (instance,fingerprint,occurrence,timestamp_ms,payload) VALUES (?,?,?,?,?)`)
      .run(event.instance,event.fingerprint,event.occurrence,event.timestamp_ms,event.payload).changes, 0);
  } finally { restored.close(); }
});

test('failure midway rolls back all normalized payloads, metrics and schema version', t => {
  const { file } = fixture(t);
  const db = new DatabaseSync(file);
  const original = rows(db, 'dns_events');
  const originalRollups = rows(db, 'query_rollups');
  db.exec("CREATE TRIGGER fail_normalization BEFORE UPDATE ON dns_events WHEN NEW.id=3 BEGIN SELECT RAISE(ABORT,'fixture migration failure'); END");
  db.close();
  assert.throws(() => new AnalyticsStore(file), /fixture migration failure/);
  const after = new DatabaseSync(file);
  try {
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 2);
    assert.deepEqual(rows(after, 'dns_events'), original);
    assert.deepEqual(rows(after, 'query_rollups'), originalRollups);
    assert.equal(after.prepare("SELECT count(*) n FROM sqlite_master WHERE name='analytics_metadata'").get().n, 0);
    after.exec('DROP TRIGGER fail_normalization');
  } finally { after.close(); }
  const retry = new AnalyticsStore(file);
  try { assert.equal(retry.normalization.corrected, 5); }
  finally { retry.close(); }
});

test('inconsistent aggregate rejects upgrade without committing partial corrections', t => {
  const { file } = fixture(t);
  const db = new DatabaseSync(file);
  db.exec('UPDATE query_rollups SET blocked=0');
  db.close();
  assert.throws(() => new AnalyticsStore(file), /Inconsistent blocked rollup/);
  const check = new DatabaseSync(file);
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(JSON.parse(check.prepare('SELECT payload FROM dns_events WHERE id=1').get().payload).filtered, true);
  } finally { check.close(); }
});

test('timing and filtering provenance survive both WebSocket payload shapes', async () => {
  const poller = new DNSPoller({}, { getSource() { return {}; }, async lookup() { return null; } }, {});
  for (const answer of [raw[0].answer, []]) {
    const [entry] = parser.parseQueryLogs([{ ...raw[0], answer }]);
    const prepared = await poller.prepareDNSEntry(entry);
    for (const message of prepared.messages) {
      assert.equal(message.data.filtered, false);
      assert.equal(message.data.filteringCategory, 'allowlisted');
      assert.equal(message.data.filteringKnown, true);
      assert.equal(message.data.upstream, 8.5);
      assert.deepEqual(message.data.upstreamTiming, { source: 'estimated', method: 'legacy-ratio-0.85' });
    }
  }
});
