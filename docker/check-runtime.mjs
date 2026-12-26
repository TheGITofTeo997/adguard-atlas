import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AnalyticsStore } from '../server/analytics-store.js';
import { createLocalGeoProvider } from '../server/local-geo-provider.js';
import {loadBundledPublicSuffixList} from '../server/security-public-suffix.js';

const suffixes=loadBundledPublicSuffixList();
assert.equal(suffixes.classifyQuestion('a.example.co.uk').value,'example.co.uk');
assert.equal(suffixes.classifyQuestion('a.tenant.github.io').value,'tenant.github.io');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-build-check-'));
const file = path.join(dir, 'analytics.sqlite');
const store = new AnalyticsStore(file);
try {
  assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  const timestamp = new Date();
  store.commitPages('build-check', [{ entries: [{ timestamp, timestampRaw: timestamp.toISOString(),
    client: 'fixture', domain: 'build-check.invalid', type: 'A', answer: [] }],
  state: { newScan: true, scan: null, watermark: Number(timestamp) } }]);
  assert.equal(store.pendingEvents, 1);
  store.completeBatch([{ id: store.pending()[0].id }]);
  assert.equal(store.pendingEvents, 0);
  assert.equal(store.eventCount, 1);
  const provider = await createLocalGeoProvider();
  assert.equal(await provider.lookup('8.8.8.8'), null);
  console.log(`Atlas SQLite WAL, batch transactions and MMDB imports verified on ${process.platform}/${process.arch}`);
} finally {
  store.close();
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
}
