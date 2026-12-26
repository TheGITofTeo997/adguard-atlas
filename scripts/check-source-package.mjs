import assert from 'node:assert/strict';

test('isolated M2A volume contract and its synthetic tests are packaged', () => {
  assert(sourceNames.includes('server/security-volume.js'));
  assert(sourceNames.includes('server/security-core-store.js'));
  assert(sourceNames.includes('server/security-core-service.js'));
  assert(sourceNames.includes('server/security-core-accumulator.js'));
  assert(sourceNames.includes('server/security-core-capture.js'));
  assert(sourceNames.includes('server/security-core-quality.js'));
  assert(sourceNames.includes('server/security-core-controller.js'));
  assert(sourceNames.includes('server/security-core-gap.js'));
  assert(sourceNames.includes('server/security-core-runtime.js'));
  assert(sourceNames.includes('server/security-core-status.js'));
  assert(sourceNames.includes('server/security-core-recovery.js'));
  for(const name of ['server/security-first-seen-audit.js','server/security-first-seen-novelty.js','scripts/check-security-first-seen-novelty.mjs','scripts/check-security-first-seen-novelty-integration.mjs','scripts/check-security-first-seen-assessment.mjs','server/security-first-seen-decisions.js','scripts/check-security-first-seen-decisions.mjs','scripts/security-first-seen-novelty-crash-worker.mjs','tests/fixtures/security-first-seen-v5.sql','tests/fixtures/security-first-seen-v6.sql','public/security-first-seen-ui.js','scripts/check-security-first-seen-audit.mjs','scripts/check-security-first-seen-ui.mjs','scripts/check-security-first-seen-ui-data.mjs','scripts/security-first-seen-audit-worker.mjs','tests/fixtures/security-first-seen-v4.sql','server/security-first-seen-sealer.js','scripts/check-security-first-seen-sealer.mjs','scripts/bench-security-first-seen-sealer.mjs','server/security-first-seen-windows.js','scripts/check-security-first-seen-windows.mjs','scripts/check-security-first-seen-warmup.mjs','scripts/security-first-seen-seal-worker.mjs','tests/fixtures/security-first-seen-v3.sql','server/security-first-seen-copies.js','scripts/check-security-first-seen-copies.mjs','server/security-first-seen-quality.js','scripts/check-security-first-seen-quality.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-first-seen-runtime.js','server/security-first-seen-routes.js','scripts/check-security-first-seen-runtime.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-first-seen-capture.js','scripts/check-security-first-seen-pipeline.mjs','scripts/bench-security-first-seen-pipeline.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-first-seen-buffer.js','scripts/check-security-first-seen-buffer.mjs','scripts/bench-security-first-seen-buffer.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-first-seen-service.js','server/security-first-seen-worker.js','scripts/check-security-first-seen-maintenance.mjs','scripts/check-security-first-seen-service.mjs','scripts/security-first-seen-worker-fixture.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-first-seen-data.js','server/security-first-seen-store.js','scripts/check-security-first-seen-store.mjs','scripts/security-first-seen-crash-worker.mjs','scripts/bench-security-first-seen.mjs'])assert(sourceNames.includes(name));
  for(const name of ['server/security-public-suffix.js','server/public-suffix-list.dat','server/public-suffix-LICENSE-MPL-2.0','server/public-suffix-SOURCE.json','scripts/check-security-public-suffix.mjs','scripts/bench-security-public-suffix.mjs'])assert(sourceNames.includes(name));
  assert(sourceNames.includes('scripts/check-security-recovery.mjs'));
  assert(sourceNames.includes('scripts/check-security-runtime.mjs'));
  assert(sourceNames.includes('scripts/check-security-gap.mjs'));
  assert(sourceNames.includes('scripts/bench-security-controller.mjs'));
  assert(sourceNames.includes('scripts/check-security-postcommit-crash.mjs'));
  assert(sourceNames.includes('scripts/security-postcommit-crash-worker.mjs'));
  assert(sourceNames.includes('scripts/check-security-controller.mjs'));
  assert(sourceNames.includes('scripts/check-security-quality.mjs'));
  assert(sourceNames.includes('scripts/check-security-capture.mjs'));
  assert(sourceNames.includes('scripts/check-security-pipeline.mjs'));
  assert(sourceNames.includes('server/security-core-scheduler.js'));
  assert(sourceNames.includes('server/security-alert-lifecycle.js'));
  assert(sourceNames.includes('server/security-alert-store.js'));
  assert(sourceNames.includes('server/security-alert-provider.js'));
  assert(sourceNames.includes('scripts/check-security-alert-provider.mjs'));
  assert(sourceNames.includes('scripts/check-security-alert-worker.mjs'));
  assert(sourceNames.includes('server/security-alert-data.js'));
  assert(sourceNames.includes('server/security-alert-routes.js'));
  assert(sourceNames.includes('scripts/check-security-alert-pages.mjs'));
  assert(sourceNames.includes('scripts/check-security-alert-api.mjs'));
  assert(sourceNames.includes('public/security-alert-ui.js'));
  assert(sourceNames.includes('scripts/check-security-alert-ui.mjs'));
  assert(sourceNames.includes('scripts/check-security-alert-ui-data.mjs'));
  assert(sourceNames.includes('scripts/check-security-alert-store.mjs'));
  assert(sourceNames.includes('scripts/check-security-alert-lifecycle.mjs'));
  assert(sourceNames.includes('scripts/check-security-core-scheduler.mjs'));
  assert(sourceNames.includes('scripts/check-security-core-accumulator.mjs'));
  assert(sourceNames.includes('scripts/bench-security-core-worker.mjs'));
  assert(sourceNames.includes('scripts/bench-security-scheduler.mjs'));
  assert(sourceNames.includes('server/security-core-worker.js'));
  assert(sourceNames.includes('scripts/check-security-core-service.mjs'));
  assert(sourceNames.includes('scripts/security-core-worker-fixture.mjs'));
  assert(sourceNames.includes('scripts/check-security-core-store.mjs'));
  assert(sourceNames.includes('server/security-aggregation.js'));
  assert(sourceNames.includes('server/security-behavior.js'));
  assert(sourceNames.includes('server/security-behavior-registry.js'));
  assert(sourceNames.includes('server/security-behavior-routes.js'));
  assert(sourceNames.includes('scripts/check-security-aggregation.mjs'));
  assert(sourceNames.includes('scripts/check-security-behavior.mjs'));
  assert(sourceNames.includes('scripts/check-security-behavior-api.mjs'));
  assert(sourceNames.includes('scripts/check-security-behavior-ui.mjs'));
  assert(sourceNames.includes('public/security-behavior-ui.js'));
  assert(sourceNames.includes('scripts/bench-security-aggregation.mjs'));
  assert(sourceNames.includes('scripts/check-security-volume.mjs'));
});

test('shared source declaration model and synthetic checks are packaged', () => {
  assert(sourceNames.includes('server/client-source-awareness.js'));
  assert(sourceNames.includes('server/client-source-routes.js'));
  assert(sourceNames.includes('public/client-source-ui.js'));
  assert(sourceNames.includes('scripts/check-client-source-api.mjs'));
  assert(sourceNames.includes('scripts/check-client-source-awareness.mjs'));
});
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { createZip, manifestName, readEntries, sourceManifest, sourceNames } from './package-source.mjs';

test('allowlist contains install, build, licenses and tests, not local or diagnostic artifacts', () => {
  for (const name of ['Dockerfile', 'docker-compose.yml', 'LICENSE', 'README.md', 'package-lock.json',
    '.env.example', 'public/traffic-visuals.js', 'scripts/check-traffic-visuals.mjs', 'scripts/check-traffic-visuals-ui.mjs', 'public/map-surface.js', 'scripts/check-map-unavailable.mjs', 'scripts/check-visual-arc-budget.mjs', 'docs/M1-COVERAGE.md', 'public/dns-outcome.js', 'scripts/check-dns-outcome.mjs', 'public/country-inspector-ui.js', 'server/geography-detail-routes.js', 'scripts/check-country-inspector.mjs', 'public/live-filters-ui.js', 'public/geography-heatmap.js', 'scripts/check-geography-heatmap.mjs', 'public/live-geography-export.js', 'scripts/check-live-export.mjs', 'public/live-geography-queries.js', 'scripts/check-live-filters-ui.mjs', 'scripts/check-live-geography.mjs',
    'server/country-first-seen.js', 'public/country-first-seen-ui.js', 'scripts/check-country-first-seen.mjs', 'public/network-intelligence.js', 'public/network-intelligence-ui.js', 'scripts/check-network-intelligence.mjs', 'public/country-watchlist.js', 'public/country-watchlist-ui.js', 'public/territory-regions.js', 'scripts/check-country-watchlist.mjs', 'public/continent-analytics-ui.js', 'server/continent-rollups.js', 'scripts/check-continents.mjs', 'public/offline-basemap.js', 'scripts/check-offline-basemap.mjs', 'public/country-analytics-ui.js', 'public/globe-experience.js', 'scripts/check-globe-experience.mjs', 'scripts/bench-segment-history-ranking.mjs', 'server/client-history-accumulator.js', 'server/client-history-worker.js', 'server/client-history-service.js', 'server/client-history-capture.js', 'scripts/check-client-capture.mjs', 'scripts/check-client-pipeline.mjs', 'scripts/check-client-profile.mjs', 'server/client-history-profile.js', 'server/client-history-routes.js', 'server/client-metadata.js', 'server/client-metadata-routes.js', 'server/client-names-capture.js', 'scripts/check-client-names.mjs', 'scripts/bench-client-names.mjs', 'public/client-metadata-ui.js', 'scripts/check-client-metadata-api.mjs', 'scripts/check-client-metadata.mjs', 'public/client-history-ui.js', 'scripts/check-client-history-api.mjs', 'scripts/check-client-history-ui.mjs', 'scripts/bench-client-history-worker.mjs', 'scripts/client-history-worker-fixture.mjs', 'scripts/check-client-history-service.mjs', 'server/client-identity.js', 'server/client-history-data.js', 'server/client-history-store.js', 'scripts/check-client-history.mjs', 'scripts/bench-client-history.mjs', 'server/segment-history-ranking.js', 'server/segment-history-routes.js', 'public/segment-history-ui.js', 'scripts/check-segment-history-ranking.mjs', 'scripts/check-segment-history-ui.mjs', 'server/segment-history-capture.js', 'scripts/bench-segment-capture.mjs', 'scripts/check-segment-capture.mjs', 'server/segment-history-schema.js', 'server/segment-history-receipts.js', 'server/segment-history-accumulator.js', 'server/segment-history-service.js', 'server/segment-history-worker.js', 'scripts/check-segment-history-service.mjs', 'scripts/segment-history-worker-fixture.mjs', 'scripts/bench-segment-history-worker.mjs', 'scripts/bench-segment-history.mjs', 'server/segment-history-data.js', 'server/segment-history-store.js', 'scripts/check-segment-history.mjs', 'scripts/bench-segment-dashboard.mjs', 'public/segment-dashboard.js', 'public/segment-dashboard-ui.js', 'scripts/check-segment-dashboard.mjs', 'scripts/bench-network-segment-live.mjs', 'server/network-segment-live.js', 'public/network-segment-live.js', 'scripts/check-network-segment-live.mjs', 'scripts/check-network-segment-live-ui.mjs', 'server/network-segment-routes.js', 'public/network-segments-ui.js', 'scripts/check-network-segments-api.mjs', 'scripts/check-network-segments-ui.mjs', 'server/network-segments.js', 'server/network-segment-settings.js', 'scripts/check-network-segments.mjs', 'scripts/bench-network-segments.mjs', 'server/network-history-countries.js', 'public/network-countries-ui.js', 'scripts/check-network-countries.mjs', 'scripts/check-network-countries-ui.mjs', 'scripts/bench-network-countries.mjs', 'server/network-history-heatmap.js', 'public/historical-heatmap-ui.js', 'scripts/check-historical-heatmap.mjs', 'scripts/check-historical-heatmap-ui.mjs', 'server/network-history-ranking.js', 'server/network-history-routes.js', 'public/network-history-ui.js', 'scripts/check-network-history-ranking.mjs', 'scripts/check-network-history-ui.mjs', 'server/network-history-protocol.js', 'server/network-history-worker.js', 'server/network-history-service.js', 'scripts/network-capture-fault-worker.mjs', 'scripts/bench-network-analytics.mjs', 'scripts/network-history-worker-fixture.mjs', 'scripts/bench-network-history-service.mjs', 'scripts/check-network-history-service.mjs', 'server/network-history-capture.js', 'server/network-history-accumulator.js', 'scripts/bench-network-capture.mjs', 'scripts/check-network-capture.mjs', 'server/network-history-data.js', 'server/network-history-store.js', 'server/network-history-reader.js', 'scripts/bench-network-history.mjs', 'scripts/check-network-history.mjs', 'scripts/network-history-crash-worker.mjs', 'scripts/geography-cohorts-prototype.mjs', 'scripts/check-geography-cohorts.mjs', 'scripts/bench-geography-cohorts.mjs', 'server/geography-history.js', 'public/geography-history-ui.js', 'scripts/check-geographic-history.mjs', 'scripts/check-geographic-history-ui.mjs', 'server/geography-routes.js', 'scripts/check-geography.mjs', 'scripts/check-country-analytics-ui.mjs', 'server/territory-regions.js', 'docs/TERRITORY-REGIONS.md', 'scripts/check-territory-regions.mjs',
    'scripts/check-upstream.mjs', 'scripts/verify-container-build.mjs',
    'tests/fixtures/mmdb/LICENSE-APACHE', 'tests/fixtures/mmdb/GeoIP2-City-Test.mmdb']) {
    assert(sourceNames.includes(name), 'Missing: ' + name);
  }
  for (const name of sourceNames) {
    assert.doesNotMatch(name, /(?:^|\/)(?:node_modules|work-|data\/|outputs\/|\.git\/|benchmark-results|CODEX-HANDOFF)/i);
    assert.doesNotMatch(name, /\.(?:pem|key|sqlite(?:-wal|-shm)?|log|zip)$/i);
    if (name.startsWith('.env')) assert.equal(name, '.env.example');
  }
});

test('read fixture includes reviewed bytes only and rejects traversal and hard links', t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'atlas-source-zip-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  fs.writeFileSync(path.join(root, 'README.md'), 'abc');
  fs.writeFileSync(path.join(root, '.env'), 'private placeholder (must not be read)');
  fs.writeFileSync(path.join(root, 'analytics.sqlite-wal'), 'must not be read');
  assert.deepEqual(readEntries(root, ['README.md']), [{ name: 'README.md', data: Buffer.from('abc') }]);
  assert.throws(() => readEntries(root, ['../README.md']), /Unsafe archive path/);
  assert.throws(() => readEntries(root, ['README.md', 'readme.md']), /Duplicate archive path/);
  fs.linkSync(path.join(root, '.env'), path.join(root, 'config.js'));
  assert.throws(() => readEntries(root, ['config.js']), /Not a regular unlinked file/);
});

test('deterministic ZIP central directory, CRC32 and manifest match fixture bytes', () => {
  const entries = [
    { name: 'README.md', data: Buffer.from('abc') },
    { name: 'public/test.js', data: Buffer.from([255, 0, 130, 10]) },
  ];
  const zip = createZip(entries);
  assert.deepEqual(zip, createZip([...entries].reverse()));
  assert.match(sourceManifest(entries).toString(), /^ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  README\.md\n/);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 3);
  let ptr = zip.readUInt32LE(end + 16);
  assert.equal(ptr + zip.readUInt32LE(end + 12), end);
  for (const { name, data } of [...entries, { name: manifestName, data: sourceManifest(entries) }]) {
    assert.equal(zip.readUInt32LE(ptr), 0x02014b50);
    const length = zip.readUInt16LE(ptr + 28);
    assert.equal(zip.subarray(ptr + 46, ptr + 46 + length).toString(), 'adguard-atlas/' + name);
    const local = zip.readUInt32LE(ptr + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt32LE(ptr + 16), crc32(data));
    const begin = local + 30 + length;
    assert.deepEqual(zip.subarray(begin, begin + zip.readUInt32LE(ptr + 24)), data);
    ptr += 46 + length;
  }
  assert.equal(ptr, end);
});

test('default CLI prints a manifest only; unknown options are rejected', () => {
  const script = fileURLToPath(new URL('./package-source.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN ONLY: no archive or output directory was created/);
  assert.match(result.stdout, /^[a-f\d]{64}  README.md$/m);
  assert.doesNotMatch(result.stdout, /ZIP SHA256:/);
  assert.notEqual(spawnSync(process.execPath, [script, '--output=./unexpected']).status, 0);
});
