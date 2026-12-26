import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore } from '../server/analytics-store.js';
import { StorageHealth } from '../server/storage-health.js';
import { Collector } from '../server/collector.js';
import { resourceSelection, resourceValues } from '../server/resource-settings.js';
import { compactStorage } from '../docker/compact-storage.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-pressure-'));
  const file = path.join(dir, 'analytics.sqlite');
  const health = new StorageHealth(file, 32 * 1024 ** 2, 0);
  const store = new AnalyticsStore(file, { storageHealth: health, ...options });
  t.after(() => {
    try { store.close(); } catch { /* test may close for a restore */ }
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  });
  return { store, health, file, dir };
}
function event(index = 0, ageDays = 0, payloadSize = 1000) {
  const timestamp = new Date(Date.now() - ageDays * 86400000 - index);
  return { timestamp, timestampRaw: timestamp.toISOString(), client: 'fixture',
    domain: `fixture-${index}.example`, type: 'A', answer: [], filtered: false,
    fixturePadding: 'x'.repeat(payloadSize) };
}
const disabled = { pruningEnabled: false, rawDays: 1, rollupDays: 90 };
const enabled = { ...disabled, pruningEnabled: true };

test('new databases reclaim incrementally while existing layout is preserved', t => {
  const { store, dir } = fixture(t);
  assert.equal(store.maintenance.layout.reclaimMode, 'incremental');
  const legacyFile = path.join(dir, 'legacy.sqlite');
  const legacy = new DatabaseSync(legacyFile);
  legacy.exec(fs.readFileSync('tests/fixtures/analytics-v2.sql', 'utf8'));
  legacy.close();
  const migrated = new AnalyticsStore(legacyFile);
  try {
    assert.equal(migrated.maintenance.layout.reclaimMode, 'offline-required');
    assert.equal(migrated.db.prepare('PRAGMA synchronous').get().synchronous, 2);
  } finally { migrated.close(); }
});

test('legacy startup with reserve but no migration headroom leaves source and backups untouched', t => {
  const { dir } = fixture(t);
  const legacyFile = path.join(dir, 'legacy.sqlite');
  const legacy = new DatabaseSync(legacyFile);
  legacy.exec(fs.readFileSync('tests/fixtures/analytics-v2.sql', 'utf8'));
  legacy.close();
  const before = fs.readFileSync(legacyFile);
  const health = new StorageHealth(legacyFile, 32 * 1024 ** 2, 16 * 1024 ** 2);
  let free = health.minFreeBytes + 1024 ** 2;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: free, bsize: 1 }));
  const filesBefore = fs.readdirSync(dir);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => new AnalyticsStore(legacyFile, { storageHealth: health }),
      { code: 'ATLAS_STARTUP_STORAGE_PRESSURE', message: /migration/ });
    assert.deepEqual(fs.readFileSync(legacyFile), before);
    assert.deepEqual(fs.readdirSync(dir), filesBefore);
  }
  free = health.minFreeBytes + 16 * 1024 ** 2;
  const migrated = new AnalyticsStore(legacyFile, { storageHealth: health });
  migrated.close();
  const backups = () => fs.readdirSync(dir).filter(name => name.startsWith('legacy.sqlite.before-v3-'));
  assert.equal(backups().length, 1);
  const backup = new DatabaseSync(path.join(dir, backups()[0]), { readOnly: true });
  try { assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 2); }
  finally { backup.close(); }
  free = health.minFreeBytes - 1;
  const reopened = new AnalyticsStore(legacyFile, { storageHealth: health });
  try {
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(reopened.retentionIndexReady, true);
    assert.throws(() => health.assertWritable(), /disk-free/);
    assert.equal(backups().length, 1);
  } finally { reopened.close(); }
});

test('migrated v3 starts below reserve without building its missing retention index, then builds it on restart', t => {
  const { store, health, file, dir } = fixture(t);
  const expired = event(0, 10);
  store.commitPage('fixture', [expired], { newScan: true, scan: null, watermark: Number(expired.timestamp) });
  store.db.exec('DROP INDEX events_retention');
  store.close();
  health.minFreeBytes = 16 * 1024 ** 2;
  let free = health.minFreeBytes - 1;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: free, bsize: 1 }));
  const pressured = new AnalyticsStore(file, { storageHealth: health });
  try {
    assert.equal(pressured.retentionIndexReady, false);
    assert.equal(pressured.prune(enabled).deferred, 'retention-index');
    assert.equal(pressured.counts().events, 1);
  } finally { pressured.close(); }
  assert.equal(fs.readdirSync(dir).filter(name => name.includes('.before-v')).length, 0);
  free = health.minFreeBytes + 16 * 1024 ** 2;
  const recovered = new AnalyticsStore(file, { storageHealth: health });
  try {
    assert.equal(recovered.retentionIndexReady, true);
    assert.equal(recovered.prune(enabled).raw, 1);
  } finally { recovered.close(); }
});

test('fresh startup defers before creating the database, then starts without requiring the full configured quota', t => {
  const { dir } = fixture(t);
  const fresh = path.join(dir, 'fresh.sqlite');
  const health = new StorageHealth(fresh, 5 * 1024 ** 3, 16 * 1024 ** 2);
  let free = health.minFreeBytes;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: free, bsize: 1 }));
  assert.throws(() => new AnalyticsStore(fresh, { storageHealth: health }),
    { code: 'ATLAS_STARTUP_STORAGE_PRESSURE', message: /bootstrap/ });
  assert.equal(fs.existsSync(fresh), false);
  free = health.minFreeBytes + 16 * 1024 ** 2;
  const started = new AnalyticsStore(fresh, { storageHealth: health });
  try {
    assert.equal(started.maintenance.layout.reclaimMode, 'incremental');
    assert.equal(started.retentionIndexReady, true);
  } finally { started.close(); }
});

test('retention consent is respected and physical reclaim is bounded, preserving rollups and checkpoint', t => {
  const { store, file } = fixture(t);
  const entries = Array.from({ length: 300 }, (_, index) => event(index, 10, 4000));
  store.commitPage('fixture', entries, { newScan: true, scan: null, watermark: Number(entries[0].timestamp) });
  const checkpoint = store.state('fixture');
  store.maintenance.run(disabled, Date.now(), { budgetMs: 100 });
  assert.equal(store.counts().events, 300);
  const before = fs.statSync(file).size;
  const result = store.maintenance.run(enabled, Date.now() + 61000, { maxPages: 64, budgetMs: 100 });
  assert.equal(result.error, null);
  assert.equal(result.prune.raw, 300);
  assert(result.reclaimedPages > 0 && result.reclaimedPages <= 64);
  assert(fs.statSync(file).size < before);
  assert.deepEqual(store.state('fixture'), checkpoint);
  assert.equal(store.counts().events, 0);
  assert.equal(store.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 300);
  assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
});

test('an external reader pins WAL, stops new writes at quota, then releases recovery without deleting data', t => {
  const { store, health, file } = fixture(t);
  store.maintenance.run(disabled, Date.now(), { budgetMs: 100 });
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM dns_events').get();
    for (let batch = 0; batch < 10; batch++) {
      store.commitPage('fixture', Array.from({ length: 100 }, (_, index) => event(batch * 100 + index, 0, 3000)), {
        newScan: true, scan: null, watermark: Date.now()
      });
    }
    health.invalidate();
    const sizes = health.sample();
    health.quotaBytes = Math.floor(sizes.usedBytes / 0.96);
    health.invalidate();
    assert.equal(health.sample().state, 'critical');
    const stoppedState = store.state('fixture');
    assert.throws(() => store.commitPage('fixture', [event(5000)], { newScan: true, scan: null }), /storage critical/);
    const pinned = store.maintenance.run(disabled, Date.now() + 15000, { budgetMs: 100 });
    assert.equal(pinned.checkpoint.busy, 1);
    assert(health.sample().walBytes > 0);
    assert.deepEqual(store.state('fixture'), stoppedState);
    reader.exec('COMMIT');
    const recovered = store.maintenance.run(disabled, Date.now() + 30000, { budgetMs: 100 });
    assert.equal(recovered.checkpoint.busy, 0);
    assert.equal(health.sample().walBytes, 0);
    assert.notEqual(health.sample().state, 'critical');
    store.commitPage('fixture', [event(5000)], { newScan: true, scan: null });
    assert.equal(store.counts().events, 1001);
  } finally { reader.close(); }
});

test('real SQLITE_FULL rolls back raw, rollups and cursor, then a retry recovers with a durable uncertain interval', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const { store, health } = fixture(t);
  const pages = store.db.prepare('PRAGMA page_count').get().page_count;
  store.db.exec(`PRAGMA max_page_count=${pages + 1}`);
  const entry = event(0, 0, 120000);
  const collector = new Collector({ async getQueryLogPage() { return { entries: [entry], oldest: null }; } }, store,
    { pageSize: 1, pagesPerPoll: 1 });
  let failure;
  try { await collector.poll(clock); } catch (error) { failure = error; }
  assert.equal(failure?.errcode & 255, 13);
  assert.equal(store.counts().events, 0);
  assert.equal(store.state('default'), null);
  assert.equal(store.db.prepare('SELECT count(*) n FROM query_rollups').get().n, 0);
  assert.equal(health.sample().reason, 'sqlite-full');
  assert(collector.storagePause);
  assert.throws(() => health.assertWritable(), /storage critical/);
  clock += 6000;
  store.db.exec('PRAGMA max_page_count=10000');
  await collector.poll(clock);
  assert.equal(store.counts().events, 1);
  assert.equal(health.writeFailure, null);
  assert.equal(collector.storagePause, null);
  const gap = store.state('default').gaps.find(gap => gap.reason === 'storage-write-deferred');
  assert.deepEqual(gap, { from: clock - 6000, to: clock, reason: 'storage-write-deferred', certainty: 'unknown' });
  assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  await collector.close();
});

test('failed first anchor preserves the original coverage start through recovery', async t => {
  const { store, health } = fixture(t);
  let blocked = true;
  const original = health.assertWritable.bind(health);
  t.mock.method(health, 'assertWritable', () => { if (blocked) throw new Error('fixture storage unavailable'); original(); });
  const first = Date.now();
  const collector = new Collector({ async getQueryLogPage() { return { entries: [], oldest: null }; } }, store,
    { pageSize: 1, flushMs: 1000 });
  await assert.rejects(collector.poll(first), /storage unavailable/);
  blocked = false;
  await collector.poll(first + 5000);
  assert.equal(store.state('default').watermark, first);
  assert.equal(store.state('default').gaps[0].from, first);
  await collector.close();
});

test('maintenance errors retain prior data and a later run recovers', t => {
  const { store } = fixture(t);
  store.commitPage('fixture', [event(0, 10)], { newScan: true, scan: null });
  store.db.exec("CREATE TRIGGER fail_retention BEFORE DELETE ON dns_events BEGIN SELECT RAISE(ABORT,'fixture maintenance failure'); END");
  const failed = store.maintenance.run(enabled);
  assert(failed.error);
  assert.equal(store.counts().events, 1);
  assert.equal(store.db.prepare('PRAGMA busy_timeout').get().timeout, 1000);
  store.db.exec('DROP TRIGGER fail_retention');
  assert.equal(store.maintenance.run(enabled).error, null);
  assert.equal(store.counts().events, 0);
});

test('offline compaction produces a validated incremental copy, preserving the source and every table', t => {
  const { store, file, dir } = fixture(t);
  store.close();
  fs.unlinkSync(file);
  const legacy = new DatabaseSync(file);
  legacy.exec(fs.readFileSync('tests/fixtures/analytics-v2.sql', 'utf8'));
  const data = Object.fromEntries(legacy.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
    .map(({ name }) => [name, legacy.prepare(`SELECT * FROM ${name}`).all().map(row => ({ ...row }))]));
  legacy.close();
  assert.throws(() => compactStorage(file), /confirm offline/);
  assert.throws(() => compactStorage(file, { confirmStopped: true, minFreeBytes: Number.MAX_SAFE_INTEGER }), /Insufficient/);
  const report = compactStorage(file, { confirmStopped: true, minFreeBytes: 0 });
  assert.equal(report.verified, true);
  assert.equal(report.sourceReplaced, false);
  assert(path.dirname(report.compacted) === dir);
  const source = new DatabaseSync(file, { readOnly: true });
  const output = new DatabaseSync(report.compacted, { readOnly: true });
  try {
    assert.equal(source.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 0);
    assert.equal(output.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2);
    for (const [name, expected] of Object.entries(data)) {
      assert.deepEqual(source.prepare(`SELECT * FROM ${name}`).all().map(row => ({ ...row })), expected);
      assert.deepEqual(output.prepare(`SELECT * FROM ${name}`).all().map(row => ({ ...row })), expected);
    }
  } finally { source.close(); output.close(); }
});

test('free-space floor is configurable with validation and stable profile defaults', () => {
  assert.equal(resourceValues(resourceSelection()).minFreeBytes, 64 * 1024 ** 2);
  assert.equal(resourceValues(resourceSelection({ overrides: { minFreeBytes: 128 * 1024 ** 2 } })).minFreeBytes, 128 * 1024 ** 2);
  for (const value of [-1, 0, 1024, NaN, 11 * 1024 ** 3]) {
    assert.throws(() => resourceSelection({ overrides: { minFreeBytes: value } }));
  }
});

test('below the disk reserve collection skips AdGuard and maintenance waits until recovery', async t => {
  const { store, health } = fixture(t);
  let free = 8 * 1024 ** 2;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: free, bsize: 1 }));
  health.minFreeBytes = 16 * 1024 ** 2;
  let requests = 0;
  const collector = new Collector({ async getQueryLogPage() {
    requests++;
    return { entries: [event()], oldest: null };
  } }, store);
  await assert.rejects(collector.poll(), /disk-free/);
  assert.equal(requests, 0);
  assert.equal(store.maintenance.run(enabled).error, 'disk-free');
  assert.equal(store.state('default'), null);
  free = 100 * 1024 ** 2;
  health.invalidate();
  await collector.poll();
  assert.equal(requests, 1);
  assert.equal(store.counts().events, 1);
  assert.equal(store.state('default').gaps[0].reason, 'storage-write-deferred');
  await collector.close();
});

for (const mode of ['batch', 'prune']) test(`process kill during ${mode} leaves durable data and checkpoint intact`, async t => {
  const { store, file } = fixture(t);
  store.commitPage('fixture', Array.from({ length: 400 }, (_, index) => event(index, 10, 4000)), {
    newScan: true, scan: null, watermark: 123456789
  });
  store.close();
  const child = spawn(process.execPath, ['scripts/storage-crash-worker.mjs', file, mode], { windowsHide: true });
  const exited = once(child, 'exit');
  let output = '';
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  const ready = new Promise(resolve => child.stdout.on('data', chunk => {
    output += chunk;
    if (output.includes('READY')) resolve();
  }));
  let timer;
  try {
    await Promise.race([ready, exited.then(() => { throw new Error(error); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Crash fixture startup timeout')), 10000); })]);
    // Dirty pages have actually spilled into WAL, beyond a token-only fixture.
    assert(fs.statSync(file + '-wal').size > 100000);
    child.kill('SIGKILL');
    await exited;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
  }
  const recovered = new AnalyticsStore(file);
  try {
    assert.equal(recovered.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(recovered.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(recovered.counts().events, 400);
    assert.equal(recovered.db.prepare('SELECT sum(queries) n FROM query_rollups').get().n, 400);
    assert.equal(recovered.state('fixture').watermark, 123456789);
  } finally { recovered.close(); }
});

function quotaFixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-projection-quota-')),file=path.join(dir,'analytics.sqlite');
 const write=(name,bytes)=>fs.writeFileSync(path.join(dir,name),Buffer.alloc(bytes));
 t.after(()=>{for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 return {dir,file,write,health:new StorageHealth(file,100,0)};
}

for(const projectionName of ['security-core.sqlite','security-alerts.sqlite','security-first-seen.sqlite'])test(projectionName+' occupancy and all companions are counted without enabling collection',t=>{
 const {health,write}=quotaFixture(t);for(const [name,n]of Object.entries({'analytics.sqlite':40,[projectionName]:40,[projectionName+'-wal']:8,[projectionName+'-shm']:2,[projectionName+'-journal']:5}))write(name,n);
 const r=health.sample(0);assert.equal(r.projectionFiles.find(x=>x.name===projectionName).usedBytes,55);assert.equal(r.usedBytes,95);assert.equal(r.state,'critical');assert.throws(()=>health.assertWritable(0),/storage critical/);
});
test('quota includes registered optional databases and every SQLite auxiliary file without changing ledger fields',t=>{
 const {health,write}=quotaFixture(t);
 for(const [name,bytes]of Object.entries({'analytics.sqlite':40,'analytics.sqlite-wal':5,'analytics.sqlite-shm':3,'analytics.sqlite-journal':2,
 'continents.sqlite':10,'continents.sqlite-wal':8,'continents.sqlite-shm':2,'continents.sqlite-journal':5,
 'country-first-seen.sqlite':5,'country-first-seen.sqlite-wal':1,'country-first-seen.sqlite-shm':1,'country-first-seen.sqlite-journal':1,
 'unrelated.sqlite':10000,'analytics.sqlite.before-v3-fixture.sqlite':20000,'analytics.sqlite.compact-fixture.sqlite':4000}))write(name,bytes);
 let result=health.sample(0);assert.equal(result.usedBytes,83);assert.equal(result.ledgerBytes,50);assert.equal(result.projectionBytes,33);
 assert.equal(result.dbBytes,40);assert.equal(result.walBytes,5);assert.equal(result.shmBytes,3);assert.equal(result.journalBytes,2);
 assert.deepEqual(result.projectionFiles.map(row=>[row.name,row.usedBytes]),[['continents.sqlite',25],['country-first-seen.sqlite',8],['network-history.sqlite',0],['segment-history.sqlite',0],['client-history.sqlite',0],['security-core.sqlite',0],['security-alerts.sqlite',0],['security-first-seen.sqlite',0]]);
 assert.equal(result.backupBytes,20000);assert.equal(result.compactionCopyBytes,4000);assert.equal(result.state,'degraded');
 write('continents.sqlite-wal',20);health.invalidate();result=health.sample(1);
 assert.equal(result.usedBytes,95);assert.equal(result.reason,'analytics-quota');assert.throws(()=>health.assertWritable(1),/storage critical/);
 write('continents.sqlite-wal',4);health.invalidate();result=health.sample(2);
 assert.equal(result.usedBytes,79);assert.equal(result.state,'healthy');assert.doesNotThrow(()=>health.assertWritable(2));
});
test('active quota sampling has fixed metadata lookups, preserves one-second cache and never creates missing projections',t=>{
 const {health,write,dir}=quotaFixture(t);write('analytics.sqlite',80);
 health.inventory={at:0,backupBytes:0,compactionCopyBytes:0};
 let calls=0;const stat=fs.statSync.bind(fs);
 t.mock.method(fs,'statSync',(...args)=>{calls++;return stat(...args);});
 t.mock.method(fs,'opendirSync',()=>{throw Error('Unexpected directory scan');});
 const before=fs.readdirSync(dir),initial=health.sample(0);
 assert.equal(initial.usedBytes,80);assert.equal(initial.projectionBytes,0);assert.equal(calls,36);
 assert.deepEqual(fs.readdirSync(dir),before);
 write('continents.sqlite',16);assert.equal(health.sample(999),initial);assert.equal(calls,36);
 assert.equal(health.sample(1000).usedBytes,96);assert.equal(calls,72);assert.equal(health.last.state,'critical');
});
test('unreadable optional database metadata fails closed instead of being counted as zero',t=>{
 const {health,write,dir}=quotaFixture(t);write('analytics.sqlite',40);write('continents.sqlite',60);
 const stat=fs.statSync.bind(fs),unreadable=path.join(dir,'continents.sqlite');
 t.mock.method(fs,'statSync',(file,...args)=>{if(file===unreadable){const error=new Error('Synthetic metadata error');error.code='EACCES';throw error;}return stat(file,...args);});
 assert.throws(()=>health.sample(0),{code:'EACCES'});assert.throws(()=>health.assertWritable(1),{code:'EACCES'});
});
for(const projectionName of ['continents.sqlite','security-core.sqlite','security-alerts.sqlite','security-first-seen.sqlite'])test('real '+projectionName+' WAL pressure pauses M0 before upstream reads and checkpoint restores collection without deleting data',async t=>{
 const {store,health,dir}=fixture(t),file=path.join(dir,projectionName);
 const projection=new DatabaseSync(file);let clock=Date.now(),requests=0;
 t.mock.method(Date,'now',()=>clock);
 const collector=new Collector({async getQueryLogPage(){requests++;return {entries:[event(0,0,500)],oldest:null};}},store,{pageSize:1,pagesPerPoll:1});
 try{
  projection.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE quota_fixture(payload BLOB);INSERT INTO quota_fixture VALUES(zeroblob(131072));PRAGMA wal_checkpoint(TRUNCATE);UPDATE quota_fixture SET payload=randomblob(131072)');
  health.invalidate();const before=health.sample();assert(before.projectionBytes>0);
  assert(before.projectionFiles.find(row=>row.name===projectionName).walBytes>0);
  health.quotaBytes=Math.ceil(before.usedBytes/0.96);health.invalidate();
  assert(before.ledgerBytes/health.quotaBytes<0.8);assert.equal(health.sample().state,'critical');
  assert.throws(()=>store.commitPage('fixture',[event(0)],{newScan:true,scan:null}),/storage critical/);
  await assert.rejects(collector.poll(clock),/storage critical/);assert.equal(requests,0);
  assert.equal(store.counts().events,0);assert.equal(store.state('default'),null);assert(collector.storagePause);
  const checkpoint=projection.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();assert.equal(checkpoint.busy,0);
  assert.equal(projection.prepare('SELECT length(payload) n FROM quota_fixture').get().n,131072);
  clock+=2000;health.invalidate();assert.equal(health.sample().state,'healthy');
  await collector.poll(clock);assert.equal(requests,1);assert.equal(store.counts().events,1);
  assert.equal(store.state('default').gaps[0].reason,'storage-write-deferred');assert.equal(collector.storagePause,null);
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,3);
  assert.equal(store.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 }finally{await collector.close();projection.close();}
});

test('segment history SQLite and auxiliary files count toward quota without a feature flag',t=>{
 const {health,write}=quotaFixture(t);for(const [name,bytes]of Object.entries({'analytics.sqlite':40,'segment-history.sqlite':40,'segment-history.sqlite-wal':8,'segment-history.sqlite-shm':2,'segment-history.sqlite-journal':5}))write(name,bytes);const sample=health.sample(0);assert.equal(sample.projectionFiles.find(row=>row.name==='segment-history.sqlite').usedBytes,55);assert.equal(sample.usedBytes,95);assert.equal(sample.state,'critical');
});
test('client history and every SQLite companion count even when capture is off',t=>{const {health,write}=quotaFixture(t);for(const [name,n]of Object.entries({'analytics.sqlite':40,'client-history.sqlite':40,'client-history.sqlite-wal':8,'client-history.sqlite-shm':2,'client-history.sqlite-journal':5}))write(name,n);const r=health.sample(0);assert.equal(r.projectionFiles.find(x=>x.name==='client-history.sqlite').usedBytes,55);assert.equal(r.usedBytes,95);assert.equal(r.state,'critical');});
