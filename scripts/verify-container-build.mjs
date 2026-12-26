// Usage: node scripts/verify-container-build.mjs [--execute] [--platform=linux/arm64|linux/amd64]
// Run only on a trusted disposable Linux Docker host with Buildx and native support or preconfigured emulation.
// Give the disposable runner its own non-production DNS and no route to the homelab: build stages need
// registry/npm/apk egress; the runtime fixture gets no network. No production service, ports,
// host mounts, secrets, registry push or deployment. Local image tags and build cache remain for inspection.
// Run the dry plan anywhere; on real runners capture stdout/stderr + exit code for each architecture.
// Local plan tests: node --test scripts/check-container-build.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const platforms = ['linux/amd64', 'linux/arm64'];
export function parseArgs(args) {
  let execute = false, platform;
  for (const arg of args) {
    if (arg === '--execute' && !execute) execute = true;
    else if (arg.startsWith('--platform=') && !platform && platforms.includes(arg.slice(11))) platform = arg.slice(11);
    else throw new Error('Unknown, repeated or invalid argument: ' + arg);
  }
  return { execute, platforms: platform ? [platform] : [...platforms] };
}

export const dockerBuildInput = Object.freeze({
  '.': ['Dockerfile', '.dockerignore', 'package.json', 'package-lock.json'],
  server: 'adguard-client.js analytics-store.js auth.js collector.js continent-rollups.js country-first-seen.js client-identity.js client-source-awareness.js client-source-routes.js client-metadata.js client-metadata-routes.js client-names-capture.js client-history-data.js client-history-store.js client-history-capture.js client-history-accumulator.js client-history-worker.js client-history-service.js client-history-profile.js client-history-routes.js dns-poller.js geo-service.js geography-detail.js geography-detail-routes.js geography-detail-reader.js geography-detail-worker.js geography-history.js geography-routes.js homepage.js index.js network-segments.js network-segment-settings.js segment-history-capture.js segment-history-data.js segment-history-ranking.js segment-history-routes.js segment-history-schema.js segment-history-receipts.js segment-history-store.js segment-history-accumulator.js segment-history-service.js segment-history-worker.js network-segment-live.js network-segment-routes.js ip-address.js local-geo-provider.js normalization-migration.js network-history-data.js network-history-ranking.js network-history-heatmap.js network-history-countries.js network-history-routes.js network-history-capture.js network-history-accumulator.js network-history-store.js network-history-reader.js network-history-protocol.js network-history-worker.js network-history-service.js query-normalization.js resource-routes.js resource-settings.js security.js security-aggregation.js security-behavior.js security-behavior-registry.js security-behavior-routes.js security-core-store.js security-core-capture.js security-core-quality.js security-core-controller.js security-core-gap.js security-core-runtime.js security-core-status.js security-core-recovery.js security-public-suffix.js security-first-seen-data.js security-first-seen-copies.js security-first-seen-quality.js security-first-seen-windows.js security-first-seen-sealer.js security-first-seen-audit.js security-first-seen-novelty.js security-first-seen-decisions.js security-first-seen-store.js security-first-seen-service.js security-first-seen-worker.js security-first-seen-buffer.js security-first-seen-capture.js security-first-seen-runtime.js security-first-seen-routes.js public-suffix-list.dat public-suffix-LICENSE-MPL-2.0 public-suffix-SOURCE.json security-core-accumulator.js security-core-scheduler.js security-alert-lifecycle.js security-alert-store.js security-alert-provider.js security-alert-data.js security-alert-routes.js security-core-service.js security-core-worker.js security-volume.js storage-health.js storage-maintenance.js store.js territory-regions.js totp.js'.split(' '),
  public: 'app.js security-behavior-ui.js security-alert-ui.js security-first-seen-ui.js atlas-mark.svg config.js continent-analytics-ui.js country-analytics-ui.js country-first-seen-ui.js country-inspector-ui.js country-watchlist.js country-watchlist-ui.js dns-outcome.js geography-filters.js geography-heatmap.js historical-heatmap-ui.js geography-history-ui.js globe-experience.js index.html live-filters-ui.js live-geography-export.js live-geography-queries.js map-surface.js network-intelligence.js network-intelligence-ui.js network-history-ui.js network-countries-ui.js segment-dashboard.js segment-dashboard-ui.js segment-history-ui.js client-history-ui.js client-source-ui.js client-metadata-ui.js network-segments-ui.js network-segment-live.js offline-basemap.js query-tracker.js resource-settings-ui.js settings-ui.js styles.css territory-regions.js traffic-visuals.js'.split(' '),
  login: ['index.html', 'login.css', 'login.js'],
  docker: ['check-runtime.mjs', 'compact-storage.mjs'],
});
for (const names of Object.values(dockerBuildInput)) Object.freeze(names);

// Stage only reviewed source files (never .env, databases, Git metadata or unused workspace contents).
// New entries in a Dockerfile COPY directory fail closed until the manifest is reviewed.
export function stageContext(root, dest) {
  const digest = createHash('sha256');
  for (const [dir, names] of Object.entries(dockerBuildInput)) {
    const from = path.join(root, dir);
    assert(lstatSync(from).isDirectory(), 'Not a real source directory: ' + dir);
    if (dir !== '.') {
      assert.deepEqual(readdirSync(from).sort(), [...names].sort(), 'Unexpected files in ' + dir + '; review manifest');
      if (dest) mkdirSync(path.join(dest, dir));
    }
    for (const name of names) {
      const file = path.join(from, name);
      assert(lstatSync(file).isFile(), 'Not a regular source file: ' + dir + '/' + name);
      const data = readFileSync(file);
      digest.update(JSON.stringify([dir, name, data.length]) + '\n').update(data);
      if (dest) writeFileSync(path.join(dest, dir, name), data, { flag: 'wx' });
    }
  }
  return digest.digest('hex');
}

export function commands(platform, id, context) {
  assert(platforms.includes(platform));
  const arch = platform.split('/')[1];
  const tag = 'atlas-m0-verify:' + id + '-' + arch;
  const base = ['--context', 'default'];
  return {
    build: [...base, 'buildx', 'build', '--builder', 'default', '--platform', platform, '--load', '--no-cache', '--progress=plain', '--tag', tag, context],
    inspect: [...base, 'image', 'inspect', '--format', '{{.Os}}/{{.Architecture}} {{.Id}}', tag],
    smoke: [...base, 'run', '--rm', '--pull=never', '--platform', platform, '--network=none', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=node', '--tmpfs=/data:rw,nosuid,nodev,noexec', '--tmpfs=/tmp:rw,nosuid,nodev,noexec,mode=1777',
      tag, 'node', '--input-type=module', '-e',
      'if (process.platform !== "linux" || process.arch !== ' + JSON.stringify(arch === 'amd64' ? 'x64' : 'arm64') +
      ') throw Error("wrong runtime architecture"); await import("./docker/check-runtime.mjs");'],
  };
}

function docker(args, capture = false) {
  const r = spawnSync('docker', args, { stdio: capture ? ['ignore','pipe','inherit'] : 'inherit', encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('Docker failed: ' + (r.signal || r.status));
  return capture ? r.stdout.trim() : undefined;
}

export function main(args) {
  const options = parseArgs(args);
  const root = fileURLToPath(new URL('../', import.meta.url));
  if (!options.execute) {
    console.log('DRY RUN ONLY: no Docker access, build, smoke or deploy. For each architecture:');
    console.log('Source fixture SHA256: ' + stageContext(root));
    for (const platform of options.platforms) console.log(JSON.stringify(commands(platform, 'UNIQUE-ID', '<staged-source>'), null, 2));
    return;
  }
  assert.equal(process.platform, 'linux', '--execute requires a disposable Linux host');
  const endpoint = docker(['context', 'inspect', 'default', '--format', '{{.Endpoints.docker.Host}}'], true);
  assert(endpoint.startsWith('unix:///'), 'A local Docker Unix socket is required');
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-m0-verify-'));
  try {
    console.log('Source fixture SHA256: ' + stageContext(root, dir));
    const id = randomUUID();
    for (const platform of options.platforms) {
      const plan = commands(platform, id, dir);
      docker(plan.build);
      const evidence = docker(plan.inspect, true);
      assert(evidence.startsWith(platform + ' sha256:'), 'Unexpected built image: ' + evidence);
      docker(plan.smoke);
      console.log('PASS isolated image fixture: ' + evidence + ' (native or preconfigured emulation)');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
