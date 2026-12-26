import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AnalyticsStore } from '../server/analytics-store.js';
import { StorageHealth } from '../server/storage-health.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-storage-bench-'));
const file = path.join(dir, 'analytics.sqlite');
const health = new StorageHealth(file, 64 * 1024 ** 2);
const store = new AnalyticsStore(file, { storageHealth: health });
const policy = { rawDays: 7, rollupDays: 90, pruningEnabled: true };
const now = Date.now();
try {
  for (let batch = 0; batch < 8; batch++) {
    const entries = Array.from({ length: 500 }, (_, i) => {
      const timestamp = new Date(now - 8 * 86400000 + batch * 500 + i);
      return { timestamp, timestampRaw: timestamp.toISOString(), client: 'fixture', domain: 'storage.example',
        type: 'A', answer: [], fixturePadding: 'x'.repeat(2000) };
    });
    store.commitPage('fixture', entries, { newScan: true, scan: null, watermark: now });
  }
  store.maintenance.run({ ...policy, pruningEnabled: false }, now);
  const before = health.sample().usedBytes;
  const rounds = [];
  for (let tick = 1; tick <= 256; tick++) {
    const report = store.maintenance.run(policy, now + tick * 60000);
    assert.equal(report.error, null);
    rounds.push({ elapsedMs: report.durationMs, reclaimed: report.reclaimedPages });
    if (!store.eventCount && !store.maintenance.layout.freePages) break;
  }
  const after = health.sample().usedBytes;
  assert(after < before);
  assert.equal(store.eventCount, 0);
  assert.equal(store.maintenance.layout.freePages, 0);
  assert.equal(store.db.prepare('SELECT sum(queries) AS n FROM query_rollups').get().n, 4000);
  console.log(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version,
    fixture: '4000 expired synthetic events, 2000 bytes padding each, accelerated maintenance clock',
    beforeBytes: before, afterBytes: after, rollupQueries: 4000, ticks: rounds.length,
    reclaimedPages: rounds.reduce((n, r) => n + r.reclaimed, 0),
    maxTickMs: Math.max(...rounds.map(r => r.elapsedMs)) }, null, 2));
} finally {
  store.close();
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
}
