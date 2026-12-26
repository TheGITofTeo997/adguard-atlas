import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RESOURCE_PROFILES } from '../server/resource-settings.js';

const LEGACY_WINDOW = 10_000;
const EXACT_MAX_LAG_MS = 60_000;
const FULL_WINDOW_PERCENTILES = [50, 95, 99];

export function parsePipelineArgs(args) {
  const [profile = 'balanced', durationText = '60', qpsText = '25'] = args;
  const duration = Number(durationText), qps = Number(qpsText);
  assert(Object.hasOwn(RESOURCE_PROFILES, profile), 'Unknown benchmark profile');
  assert(Number.isInteger(duration) && duration >= 1 && duration <= 86400, 'Duration must be 1-86400 seconds');
  assert(Number.isInteger(qps) && qps >= 1 && qps <= 250, 'QPS must be 1-250');
  return { profile, duration, qps };
}

export function createLiveLagMetrics() {
  // 320,004 bytes total; no per-frame allocation or shift() on the hot path.
  // Max configured run is 86,400 * 250 generated frames, below uint32 saturation.
  const bins = new Uint32Array(EXACT_MAX_LAG_MS + 1);
  const recent = new Float64Array(LEGACY_WINDOW);
  let received = 0, invalidSamples = 0, clockSkewSamples = 0, overflowSamples = 0;

  return {
    get received() { return received; },
    observe(lagMs) {
      recent[received % LEGACY_WINDOW] = lagMs;
      received++;
      if (!Number.isSafeInteger(lagMs)) invalidSamples++;
      else if (lagMs < 0) clockSkewSamples++;
      else if (lagMs > EXACT_MAX_LAG_MS) overflowSamples++;
      else bins[lagMs]++;
    },

    snapshot() {
      const lagSamplesRetained = Math.min(received, LEGACY_WINDOW);
      const firstRecent = received - lagSamplesRetained;
      const sortedRecent = Array.from({ length: lagSamplesRetained }, (_, offset) =>
        recent[(firstRecent + offset) % LEGACY_WINDOW]).sort((a, b) => a - b);
      const legacyP95 = sortedRecent[Math.floor((lagSamplesRetained - 1) * 0.95)];

      // Nearest rank over all valid samples, including those above the exact range.
      // An overflow percentile is a lower bound, never a capped value that can pass a budget.
      const eligibleSamples = received - invalidSamples - clockSkewSamples;
      const percentiles = FULL_WINDOW_PERCENTILES.map(percentile => ({ percentile,
        rank: Math.ceil(eligibleSamples * percentile / 100), ms: null, lowerBoundMs: null }));
      if (eligibleSamples > 0) {
        let rankIndex = 0, observed = 0;
        for (let ms = 0; ms < bins.length && rankIndex < percentiles.length; ms++) {
          observed += bins[ms];
          while (rankIndex < percentiles.length && observed >= percentiles[rankIndex].rank) {
            percentiles[rankIndex++].ms = ms;
          }
        }
        while (rankIndex < percentiles.length) percentiles[rankIndex++].lowerBoundMs = EXACT_MAX_LAG_MS + 1;
      }
      return {
        received,
        liveLagP95Ms: Number.isFinite(legacyP95) ? legacyP95 : null,
        lagSamplesRetained,
        liveLagP95Scope: 'last-up-to-10000-received-frames-legacy',
        liveLagFullWindow: {
          scope: 'all-received-dns-frames-through-drain',
          method: 'nearest-rank-histogram-1ms',
          exactMaxMs: EXACT_MAX_LAG_MS,
          storageBytes: bins.byteLength + recent.byteLength,
          receivedSamples: received, eligibleSamples, invalidSamples, clockSkewSamples, overflowSamples,
          exactP50Ms: percentiles[0].ms, exactP95Ms: percentiles[1].ms, exactP99Ms: percentiles[2].ms,
          lowerBoundsMs: { p50: percentiles[0].lowerBoundMs, p95: percentiles[1].lowerBoundMs,
            p99: percentiles[2].lowerBoundMs }
        }
      };
    }
  };
}

async function runBenchmark({ profile, duration, qps }) {
  const { default: WebSocket } = await import('ws');
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const root = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, 'atlas-benchmark-pipeline-'));
  let generated = 0;
  let records = [];
  const upstream = http.createServer((req, res) => {
    const target = new URL(req.url, 'http://fixture.local');
    res.setHeader('Content-Type', 'application/json');
    if (target.pathname === '/control/querylog') {
      const older = target.searchParams.get('older_than');
      const selected = records.filter(row => !older || row.time < older)
        .slice(0, Number(target.searchParams.get('limit') || 500));
      res.end(JSON.stringify({ data: selected, oldest: selected.at(-1)?.time || '' }));
    } else res.end(JSON.stringify({ num_dns_queries: generated, top_queried_domains: [], top_clients: [] }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const limits = RESOURCE_PROFILES[profile];
  const fingerprint = createHash('sha256');
  const sources = ['package.json', 'package-lock.json', 'scripts/bench-pipeline.mjs'];
  for (const dir of ['server', 'public', 'login']) {
    sources.push(...fs.readdirSync(dir).filter(name => fs.statSync(path.join(dir, name)).isFile()).map(name => `${dir}/${name}`));
  }
  for (const file of sources.sort()) fingerprint.update(file).update('\0').update(fs.readFileSync(file));
  const sourceSha256 = fingerprint.digest('hex');
  const child = spawn(process.execPath, ['server/index.js'], { windowsHide: true, env: {
    ...process.env, NODE_ENV: 'development', PORT: String(port), DATA_DIR: dir,
    ADGUARD_URL: `http://127.0.0.1:${upstream.address().port}`, ADGUARD_USERNAME: 'fixture', ADGUARD_PASSWORD: 'fixture',
    DASHBOARD_USER: 'fixture', DASHBOARD_PASSWORD: 'fixture-benchmark-password', SESSION_SECRET: 'fixture-benchmark-key',
    COOKIE_SECURE: 'false', ATLAS_COLLECTION_MODE: 'continuous', ATLAS_RESOURCE_PROFILE: profile,
    POLL_INTERVAL_MS: String(limits.pollMs), GEOIP_MAX_CACHE_SIZE: String(limits.cacheEntries),
    MAX_CONCURRENT_ARCS: String(limits.maxArcs), ATLAS_GEOIP_MODE: 'local', ATLAS_DEBUG_DNS: 'false',
    GEOIP_CITY_DB: path.resolve('tests/fixtures/mmdb/GeoIP2-City-Test.mmdb'), GEOIP_ASN_DB: '',
    HOMEPAGE_API_TOKEN: ''
  } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-12000); });
  let socket, pump;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) throw new Error(output);
      try { ready = (await fetch(base + '/health')).ok; } catch { /* startup */ }
      if (ready) break;
      await sleep(100);
    }
    assert(ready, output);
    const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'fixture', password: 'fixture-benchmark-password' }) });
    assert(login.ok);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const sample = async () => {
      const response = await fetch(base + '/api/v1/system', { headers: { Cookie: cookie } });
      assert(response.ok, 'System API unavailable');
      return response.json();
    };
    const lagMetrics = createLiveLagMetrics();
    socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie, Origin: base } });
    socket.on('message', data => {
      const message = JSON.parse(data);
      if (message.type === 'dns_query') {
        lagMetrics.observe(Date.now() - Date.parse(message.timestamp));
      }
    });
    await once(socket, 'open');
    const initial = await sample();
    const started = performance.now();
    let emitted = 0;
    const emit = () => {
      const elapsed = Math.min(duration * 1000, performance.now() - started);
      const target = Math.floor(elapsed * qps / 1000);
      const batch = [];
      while (emitted < target) {
        const suffix = String(emitted++ % 1000000).padStart(6, '0');
        const time = new Date().toISOString().replace('Z', suffix + 'Z');
        batch.push({ time, client: '192.168.1.2', status: 'NOERROR', elapsedMs: '5',
          question: { name: 'load.fixture', type: 'A' }, answer: [{ type: 'A', value: '81.2.69.160' }] });
        generated++;
      }
      records = [...batch.reverse(), ...records].slice(0, 10000);
    };
    pump = setInterval(emit, 20);
    const samples = [initial];
    while (performance.now() - started < duration * 1000) {
      await sleep(Math.min(15000, duration * 1000 - (performance.now() - started)));
      samples.push(await sample());
    }
    emit();
    clearInterval(pump);
    let final = await sample();
    for (let attempt = 0; attempt < 300; attempt++) {
      if (final.collector.persistedEvents === generated && final.collector.pendingEvents === 0 &&
          final.collector.bufferedEvents === 0 && lagMetrics.received >= generated) break;
      await sleep(100);
      final = await sample();
    }
    samples.push(final);
    const elapsedSeconds = (performance.now() - started) / 1000;
    const cpu = final.process.cpuMicros.user + final.process.cpuMicros.system -
      initial.process.cpuMicros.user - initial.process.cpuMicros.system;

    const verification = new DatabaseSync(path.join(dir, 'analytics.sqlite'), { readOnly: true });
    let sqliteEvents, sqliteRollupQueries;
    try {
      sqliteEvents = verification.prepare('SELECT count(*) n FROM dns_events').get().n;
      sqliteRollupQueries = verification.prepare('SELECT coalesce(sum(queries),0) n FROM query_rollups').get().n;
    } finally { verification.close(); }
    const report = {
      scope: 'Synthetic HTTP upstream, one WebSocket consumer, local test MMDB; no browser rendering or real DNS server',
      platform: process.platform, arch: process.arch, node: process.version, version: JSON.parse(fs.readFileSync('package.json')).version,
      sourceSha256, profile, requestedSeconds: duration, elapsedIncludingDrainSeconds: elapsedSeconds, qps,
      generated, persisted: final.collector.persistedEvents,
      sqliteEvents, sqliteRollupQueries,
      pending: final.collector.pendingEvents, buffered: final.collector.bufferedEvents,
      cpuMeanOneCorePercent: cpu / (elapsedSeconds * 1000000) * 100,
      sampledPeakRssBytes: Math.max(...samples.map(row => row.process.rssBytes)),
      sampledPeakPending: Math.max(...samples.map(row => row.collector.pendingEvents)),
      sampledPeakBuffered: Math.max(...samples.map(row => row.collector.bufferedEvents)),
      ...lagMetrics.snapshot(), receivedFrameCountMatchesGenerated: lagMetrics.received === generated,
      storage: final.storage,
      remoteGeoRequests: final.enrichment.apiCalls, realDnsLatency: null
    };
    console.log(JSON.stringify(report, null, 2));
    if (report.persisted !== generated || sqliteEvents !== generated || sqliteRollupQueries !== generated ||
        report.pending || report.buffered) process.exitCode = 1;
  } finally {
    clearInterval(pump);
    socket?.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    await new Promise(resolve => upstream.close(resolve));
    if (!path.resolve(dir).startsWith(root + path.sep)) throw new Error('Invalid benchmark directory');
    fs.rmSync(dir, { recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runBenchmark(parsePipelineArgs(process.argv.slice(2)));
}
