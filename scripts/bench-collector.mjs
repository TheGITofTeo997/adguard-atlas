
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { AnalyticsStore } from '../server/analytics-store.js';

const root = path.resolve('work-benchmark');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'sqlite-'));
const file = path.join(dir, 'analytics.sqlite');
const store = new AnalyticsStore(file);
const timestamp = new Date('2026-11-27T12:00:00Z');
const start = performance.now();
const cpu = process.cpuUsage();
try {
  for (let batch = 0; batch < 20; batch++) {
    const entries = Array.from({ length: 500 }, (_, index) => ({
      timestamp,
      timestampRaw: '2026-11-27T12:00:00.' + String(batch * 500 + index).padStart(9, '0') + 'Z',
      client: '192.168.1.2', domain: 'fixture.example', type: 'A',
      status: 'NOERROR', answer: ['1.1.1.1'], filtered: false
    }));
    store.commitPage('fixture', entries, {
      newScan: batch === 0, watermark: Number(timestamp),
      scan: batch === 19 ? null : { cursor: String(batch) }
    });
  }
  const sizes = {};
  for (const suffix of ['', '-wal', '-shm']) {
    sizes[suffix || 'db'] = fs.existsSync(file + suffix) ? fs.statSync(file + suffix).size : 0;
  }
  console.log(JSON.stringify({
    fixture: '10000 raw DNS events, 20 commits, synchronous FULL',
    durationMs: Math.round(performance.now() - start), cpuMicros: process.cpuUsage(cpu),
    rssBytes: process.memoryUsage().rss, filesBytes: sizes, ...store.counts()
  }, null, 2));
} finally {
  store.close();
  if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid benchmark directory');
  fs.rmSync(dir, { recursive: true });
}

