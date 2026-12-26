import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../server/analytics-store.js';

const count = Number(process.argv[2] ?? 10000);
if (!Number.isSafeInteger(count) || count < 1 || count > 1000000) throw new Error('Use 1..1000000 fixture events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-upgrade-bench-'));
const file = path.join(dir, 'analytics.sqlite');
let db;
let store;
try {
  db = new DatabaseSync(file);
  db.exec(fs.readFileSync('tests/fixtures/analytics-v2.sql', 'utf8'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    DELETE FROM dns_answers; DELETE FROM dns_events; DELETE FROM scan_counts;
    DELETE FROM checkpoints; DELETE FROM query_rollups; DELETE FROM country_rollups;`);
  const seed = JSON.parse(fs.readFileSync('tests/fixtures/normalization-adguard.json', 'utf8'))[0];
  const insert = db.prepare(`INSERT INTO dns_events
    (instance,fingerprint,occurrence,timestamp_ms,payload,enriched) VALUES ('fixture',?,1,?,?,1)`);
  const answer = db.prepare("INSERT INTO dns_answers VALUES (?,'1.1.1.1','observed',?)");
  const rollup = db.prepare(`INSERT INTO query_rollups VALUES (?,'fixture',1,1,0,0)
    ON CONFLICT(minute,instance) DO UPDATE SET queries=queries+1,blocked=blocked+1`);
  db.exec('BEGIN IMMEDIATE');
  for (let index = 0; index < count; index++) {
    const timestamp = new Date(Date.parse(seed.time) + index);
    const entry = { timestamp, timestampRaw: timestamp.toISOString(), client: seed.client,
      domain: `fixture-${index}.example`, type: 'A', status: 'NOERROR', elapsed: '10.00',
      answer: ['1.1.1.1'], cname: null, upstream: 'fixture', upstreamElapsed: 8.5,
      cached: false, filtered: true, reason: 'NotFilteredWhiteList' };
    const fingerprint = createHash('sha256').update(JSON.stringify([
      entry.timestampRaw,entry.client,entry.domain,entry.type,entry.status,entry.answer,
      entry.cname,entry.filtered,entry.cached,entry.elapsed,entry.upstream
    ])).digest('hex');
    const { lastInsertRowid } = insert.run(fingerprint, Number(timestamp), JSON.stringify(entry));
    answer.run(lastInsertRowid, JSON.stringify({ country: 'Italy' }));
    rollup.run(Math.floor(Number(timestamp) / 60000));
  }
  db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
  db.close(); db = null;
  const beforeBytes = fs.statSync(file).size;
  const cpu = process.cpuUsage();
  const started = performance.now();
  store = new AnalyticsStore(file);
  const durationMs = performance.now() - started;
  const cpuMicros = process.cpuUsage(cpu);
  const rssBytes = process.memoryUsage.rss();
  assert.equal(store.normalization.corrected, count);
  assert.equal(store.counts().events, count);
  assert.equal(store.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, count);
  assert.equal(store.db.prepare('SELECT sum(blocked) n FROM query_rollups').get().n, 0);
  assert.equal(store.db.prepare('SELECT sum(hits) n FROM country_rollups').get().n, count);
  const filesBytes = {};
  for (const [name, target] of Object.entries({ db: file, wal: file + '-wal', shm: file + '-shm', backup: store.migrationBackup })) {
    filesBytes[name] = fs.existsSync(target) ? fs.statSync(target).size : 0;
  }
  console.log(JSON.stringify({ fixture: 'schema-v2 all-allowlist, one observed country/event, backup + v3 startup migration',
    node: process.version, platform: process.platform, arch: process.arch, count, beforeBytes,
    durationMs: Math.round(durationMs), cpuMicros, rssBytes, filesBytes, report: store.normalization,
    note: 'Single Windows/filesystem sample. RSS is final and includes fixture driver. No hardware or peak-memory validation.' }, null, 2));
} finally {
  db?.close(); store?.close();
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
}
