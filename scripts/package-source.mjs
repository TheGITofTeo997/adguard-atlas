// Source snapshot CLI (Node 24): node scripts/package-source.mjs [--write]
// Default prints the reviewed manifest without creating a folder or archive. --write emits one
// non-overwriting ZIP in the sibling adguard-atlas-releases directory. Use a settled checkout.
// Docs handoff, diagnostic reports, demo media and all private runtime inputs are excluded.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32 } from 'node:zlib';
import { dockerBuildInput, stageContext } from './verify-container-build.mjs';

const cap = 16 * 1024 * 1024;
const zipRoot = 'adguard-atlas/';
export const manifestName = 'SOURCE-MANIFEST.sha256';
const sortByName = entries => [...entries].sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
const hash = data => createHash('sha256').update(data).digest('hex');
const buildNames = Object.entries(dockerBuildInput)
  .flatMap(([dir, names]) => dir === '.' ? names : names.map(name => dir + '/' + name));

const pinnedExamples = {
  '.env.example': '492bd629b355c969855194fd5ed808830a56860546afea8c6c8c2159d8cae2a0',
  'homepage-services.example.yaml': '3b1f3c0066755e5dc6df926b0a687a8af1cf652ced02d26ae15e45c0b0c31be7',
};
const pinnedSyntheticMmdb = {
  'tests/fixtures/mmdb/GeoIP2-City-Test.mmdb': '1394af009121820d43b620fea19fc4b6f09141698091c00f70f225a982389035',
  'tests/fixtures/mmdb/GeoIP2-Country-Test.mmdb': 'fc12d6470b35b70bd3e4534dd433d3e262a6c73f7682f85c344e832d4190f02b',
  'tests/fixtures/mmdb/GeoLite2-ASN-Test.mmdb': 'a0f9e8614ad582ba1af3eeb18ead666f73ad6e4cbd5280f80d5d4d95bbe6c3f1',
};
export const sourceNames = Object.freeze([...buildNames,
  ...Object.keys(pinnedExamples), ...Object.keys(pinnedSyntheticMmdb),
  'scripts/bench-security-controller.mjs',
  'scripts/check-security-runtime.mjs',
  'scripts/check-security-recovery.mjs',
  'scripts/check-security-public-suffix.mjs', 'scripts/bench-security-public-suffix.mjs',
  'scripts/check-security-first-seen-store.mjs', 'scripts/security-first-seen-crash-worker.mjs', 'scripts/bench-security-first-seen.mjs',
  'scripts/check-security-first-seen-maintenance.mjs', 'scripts/check-security-first-seen-service.mjs', 'scripts/security-first-seen-worker-fixture.mjs',
  'scripts/check-security-first-seen-buffer.mjs', 'scripts/bench-security-first-seen-buffer.mjs',
  'scripts/check-security-first-seen-pipeline.mjs', 'scripts/bench-security-first-seen-pipeline.mjs',
  'scripts/check-security-first-seen-runtime.mjs',
  'scripts/check-security-first-seen-audit.mjs', 'scripts/check-security-first-seen-ui.mjs', 'scripts/check-security-first-seen-ui-data.mjs', 'scripts/security-first-seen-audit-worker.mjs', 'tests/fixtures/security-first-seen-v4.sql',
  'scripts/check-security-first-seen-copies.mjs',
  'scripts/check-security-first-seen-quality.mjs',
  'scripts/check-security-first-seen-windows.mjs', 'scripts/check-security-first-seen-warmup.mjs', 'scripts/check-security-first-seen-novelty.mjs', 'scripts/check-security-first-seen-novelty-integration.mjs','scripts/check-security-first-seen-assessment.mjs', 'scripts/check-security-first-seen-decisions.mjs','scripts/security-first-seen-novelty-crash-worker.mjs', 'tests/fixtures/security-first-seen-v5.sql','tests/fixtures/security-first-seen-v6.sql',
  'scripts/check-security-first-seen-sealer.mjs', 'scripts/bench-security-first-seen-sealer.mjs',
  'scripts/security-first-seen-seal-worker.mjs', 'tests/fixtures/security-first-seen-v3.sql',
  'scripts/check-security-postcommit-crash.mjs', 'scripts/security-postcommit-crash-worker.mjs',
  '.gitignore', 'CHANGELOG.md', 'DEPLOY-NAS.md', 'docker-compose.yml', 'HOMEPAGE.md', 'LICENSE', 'README.md', 'vitest.config.js',
  ...'ARCHITECTURE GEOIP IMPLEMENTATION_STATUS M1-COVERAGE NORMALIZATION PERFORMANCE ROADMAP TERRITORY-REGIONS'.split(' ').map(x => 'docs/' + x + '.md'),
  ...'check-security-gap check-security-controller check-security-quality check-security-capture check-security-pipeline check-security-alert-ui check-security-alert-ui-data check-security-alert-api check-security-alert-pages check-security-alert-worker check-security-alert-provider check-security-alert-store check-security-alert-lifecycle check-security-core-scheduler bench-security-scheduler bench-security-core-worker check-security-core-accumulator check-security-core-service security-core-worker-fixture check-security-core-store check-security-aggregation check-security-behavior check-security-behavior-api check-security-behavior-ui bench-security-aggregation check-security-volume check-client-source-api check-client-source-awareness check-client-names bench-client-names check-client-metadata-api check-client-metadata check-client-history-api check-client-history-ui check-client-profile check-client-pipeline check-client-capture bench-client-history-worker client-history-worker-fixture check-client-history-service check-client-history bench-client-history bench-segment-history-ranking check-segment-history-ranking check-segment-history-ui bench-segment-capture check-segment-capture bench-segment-history-worker bench-segment-history bench-segment-dashboard bench-collector bench-geography-cohorts bench-network-segment-live bench-network-segments bench-network-history bench-network-history-service bench-network-capture bench-network-analytics bench-network-countries bench-m0 bench-live-geography bench-normalization bench-pipeline bench-storage check-batching check-collector check-container-build check-continents check-country-analytics-ui check-country-first-seen check-country-inspector check-country-watchlist check-dns-outcome check-geographic-history check-geographic-history-ui check-geography check-geography-detail check-geography-cohorts check-geography-filters check-geography-heatmap check-historical-heatmap check-historical-heatmap-ui check-globe-experience check-live-export check-live-filters-ui check-live-geography check-m0 check-map-unavailable check-network-history check-network-segments segment-history-worker-fixture check-segment-history-service check-segment-history check-segment-dashboard check-network-segment-live check-network-segment-live-ui check-network-segments-api check-network-segments-ui check-network-countries check-network-countries-ui check-network-capture check-network-history-service check-network-history-ranking check-network-history-ui check-network-intelligence check-normalization check-offline-basemap-unit check-offline-basemap check-pipeline-lag check-res-dns check-resources check-source-package check-storage check-territory-regions check-traffic-visuals check-traffic-visuals-ui check-upstream check-upstream-health check-visual-arc-budget compare-res-dns e2e network-capture-fault-worker network-history-worker-fixture network-history-crash-worker geography-cohorts-prototype package-source storage-crash-worker verify-container-build'.split(' ').map(x => 'scripts/' + x + '.mjs'),
  ...'adguard-client auth dns-poller geo-provider geo-service query-tracker totp'.split(' ').map(x => 'tests/' + x + '.test.js'),
  'tests/fixtures/analytics-v2.sql', 'tests/fixtures/normalization-adguard.json',
  ...'LICENSE-APACHE LICENSE-MIT README.md SHA256SUMS UPSTREAM-COMMIT.txt'.split(' ').map(x => 'tests/fixtures/mmdb/' + x),
].sort());

function checkNames(names) {
  assert.equal(new Set(names.map(x => x.toLowerCase())).size, names.length, 'Duplicate archive path');
  for (const name of names) {
    assert(name.split('/').every(part => /^[a-z0-9._-]+$/i.test(part) && !part.endsWith('.')), 'Unsafe archive path: ' + name);
  }
}

function requireDirectory(dir) {
  assert(lstatSync(dir).isDirectory(), 'Not a real directory: ' + dir);
  assert(!path.relative(dir, realpathSync(dir)), 'Directory resolves outside its expected location: ' + dir);
}

// Exact names only. Check directory boundaries and reject symlinks, junctions and hard links.
export function readEntries(root, names) {
  requireDirectory(root);
  checkNames(names);
  let bytes = 0;
  return [...names].sort().map(name => {
    const parts = name.split('/');
    const file = path.join(root, ...parts);
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      requireDirectory(parent);
    }
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.nlink === 1 && !path.relative(file, realpathSync(file)), 'Not a regular unlinked file: ' + name);
    assert(bytes + stat.size <= cap, 'Snapshot source exceeds 16 MiB');
    const data = readFileSync(file);
    assert.equal(data.length, stat.size, 'Source changed while reading: ' + name);
    bytes += data.length;
    return { name, data };
  });
}

// Standard sha256sum format. The manifest covers every archived source file, not itself.
export function sourceManifest(entries) {
  return Buffer.from(sortByName(entries).map(({ name, data }) => hash(data) + '  ' + name + '\n').join(''));
}

// ZIP32 Store, fixed metadata and ordering, no dependencies or utilities installed.
// Stored entries are intentional so identical input has identical output across zlib versions.
export function createZip(entries) {
  const localRecords = [], centralRecords = [];
  let offset = 0, centralSize = 0;
  const files = [...sortByName(entries), { name: manifestName, data: sourceManifest(entries) }];
  checkNames(files.map(x => x.name));
  for (const { name, data } of files) {
    const filename = Buffer.from(zipRoot + name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    localRecords.push(local, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // Unix, ZIP v2.0
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(0x81a40000, 38); // regular file, 0644
    central.writeUInt32LE(offset, 42);
    centralRecords.push(central, filename);
    offset += local.length + filename.length + data.length;
    centralSize += central.length + filename.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localRecords, ...centralRecords, end]);
}

export function main(args) {
  assert(!args.length || (args.length === 1 && args[0] === '--write'), 'Usage: node scripts/package-source.mjs [--write]');
  const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
  const entries = readEntries(root, sourceNames);
  const files = new Map(entries.map(({ name, data }) => [name, data]));
  const dockerDigest = stageContext(root);
  // Pin known placeholder-only templates and known synthetic MMDB binaries.
  for (const [name, digest] of Object.entries(pinnedExamples)) {
    assert.equal(hash(files.get(name).toString('utf8').replaceAll('\r\n', '\n')), digest, 'Template changed; review its placeholder values: ' + name);
  }
  for (const [name, digest] of Object.entries(pinnedSyntheticMmdb)) {
    assert.equal(hash(files.get(name)), digest, 'Synthetic fixture changed: ' + name);
  }
  const { name, version } = JSON.parse(files.get('package.json'));
  assert(name === 'adguard-atlas' && /^[a-z0-9][a-z0-9.+-]{0,63}$/i.test(version), 'Unexpected package identity');
  const manifest = sourceManifest(entries);
  const sourceDigest = hash(manifest);
  console.log('Docker input SHA256: ' + dockerDigest);
  console.log('Source manifest SHA256: ' + sourceDigest + ' (' + entries.length + ' files, package ' + version + ')');
  if (!args.length) {
    console.log('DRY RUN ONLY: no archive or output directory was created.');
    process.stdout.write(manifest);
    return;
  }
  const parent = path.dirname(root);
  requireDirectory(parent);
  const out = path.join(parent, 'adguard-atlas-releases');
  try { mkdirSync(out); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  requireDirectory(out);
  const archive = createZip(entries);
  const stamp = new Date().toISOString().replaceAll(/[-:.]/g, '');
  const target = path.join(out, 'adguard-atlas-' + version + '-source-' + stamp + '-' + randomUUID() + '.zip');
  writeFileSync(target, archive, { flag: 'wx' });
  console.log(target);
  console.log('ZIP SHA256: ' + hash(archive));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
