import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { compareResDns } from './compare-res-dns.mjs';

const context = {
  source: 'synthetic-fixture', execution: 'fixture', os: 'win32', arch: 'x64', device: 'other',
  rigSha256: 'a'.repeat(64), fixtureSha256: 'b'.repeat(64), resolverVersion: '0.0.0-fixture',
  tool: 'fixture', toolVersion: '1.0', transport: 'udp', cache: 'warm', browser: 'closed',
  profile: 'balanced', targetQps: 25, durationSeconds: 4
};
const native = { source: 'isolated-dns-lab', execution: 'native', os: 'linux', arch: 'arm64',
  device: 'raspberry-pi-5', tool: 'dnsperf', durationSeconds: 3600 };
const sourceSha = 'c'.repeat(64);
function report(role, p95Ms, overrides = {}) {
  const { metadata = {}, metrics = {}, ...shape } = overrides;
  return { schema: 'atlas-res-dns-v1', role, metric: 'dns-response-latency-nearest-rank-ms',
    atlasSourceSha256: role === 'baseline' ? null : sourceSha, context: { ...context, ...metadata },
    measurement: { sent: 100, timedOut: 0, otherLost: 0, latencySamples: 100, p95Ms, ...metrics }, ...shape };
}

test('small baseline uses the 1 ms floor; exact limit passes but one nanosecond over fails', () => {
  const baseline = report('baseline', 0.1);
  const boundary = compareResDns(baseline, report('with-atlas', 1.1));
  assert.equal(boundary.status, 'pass');
  assert.deepEqual(boundary.checks.p95, { status: 'pass', baselineMs: 0.1, withAtlasMs: 1.1,
    deltaMs: 1, maxAllowedDeltaMs: 1 });
  assert.equal(compareResDns(baseline, report('with-atlas', 1.100001)).status, 'fail');
  assert.equal(boundary.armDnsEvidence.status, 'not-measured');
  assert.equal(boundary.m0ReleaseGate, 'not-measured');
});

test('large baseline uses the 10% limit, without floating-point boundary errors', () => {
  const baseline = report('baseline', 20.1);
  const result = compareResDns(baseline, report('with-atlas', 22.11));
  assert.equal(result.status, 'pass');
  assert.equal(result.checks.p95.maxAllowedDeltaMs, 2.01);
  assert.equal(compareResDns(baseline, report('with-atlas', 22.110001)).status, 'fail');
  const fractional = report('baseline', 18.000001);
  assert.equal(compareResDns(fractional, report('with-atlas', 19.800001)).status, 'pass');
  assert.equal(compareResDns(fractional, report('with-atlas', 19.800002)).status, 'fail');
});

test('DNS improvement cannot hide extra timeouts or packet loss', () => {
  const baseline = report('baseline', 4);
  const timeouts = compareResDns(baseline, report('with-atlas', 1, { metrics: { timedOut: 1, latencySamples: 99 } }));
  assert.equal(timeouts.status, 'fail');
  assert.equal(timeouts.checks.p95.status, 'pass');
  assert.equal(timeouts.checks.timeouts.status, 'fail');
  assert.equal(timeouts.checks.loss.status, 'fail');
  const lost = compareResDns(baseline, report('with-atlas', 1, { metrics: { otherLost: 1, latencySamples: 99 } }));
  assert.equal(lost.checks.timeouts.status, 'pass');
  assert.equal(lost.checks.loss.status, 'fail');
});

test('missing reports or synthetic HTTP/WebSocket pipeline reports are not DNS measurements', () => {
  const missing = compareResDns(undefined, undefined);
  assert.equal(missing.status, 'not-measured');
  assert.deepEqual(missing.reasons, ['baseline-missing', 'with-atlas-missing']);
  const syntheticPipeline = {
    scope: 'Synthetic HTTP upstream, one WebSocket consumer, local test MMDB; no browser rendering or real DNS server',
    realDnsLatency: null, profile: 'balanced', durationSeconds: 4, liveLagP95Ms: 99
  };
  const stillMissing = compareResDns(report('baseline', 2), syntheticPipeline);
  assert.equal(stillMissing.status, 'not-measured');
  assert.deepEqual(stillMissing.reasons, ['with-atlas-synthetic-pipeline']);
  assert.equal(compareResDns(report('baseline', 2, { measurement: null }), report('with-atlas', 2)).status, 'not-measured');
});

test('zero valid latency samples cannot pass, but all requests being lost can prove failure', () => {
  const empty = { metrics: { sent: 0, latencySamples: 0 } };
  const unavailable = compareResDns(report('baseline', null, empty), report('with-atlas', null, empty));
  assert.equal(unavailable.status, 'not-measured');
  const lostAll = report('with-atlas', null, { metrics: { timedOut: 100, latencySamples: 0 } });
  const result = compareResDns(report('baseline', 2), lostAll);
  assert.equal(result.status, 'fail');
  assert.equal(result.checks.p95.status, 'not-measured');
  assert.equal(result.checks.loss.status, 'fail');
});

test('different rigs, query fixtures, tool, conditions or sent counts are incomparable', () => {
  const result = compareResDns(report('baseline', 2), report('with-atlas', 8, {
    metadata: { rigSha256: 'd'.repeat(64), fixtureSha256: 'f'.repeat(64), transport: 'tcp',
      cache: 'cold', browser: 'open', toolVersion: '2.0', targetQps: 10, durationSeconds: 10 },
    metrics: { sent: 99, latencySamples: 99 }
  }));
  assert.equal(result.status, 'not-measured');
  assert.deepEqual(new Set(result.reasons), new Set([
    'incomparable:context.rigSha256', 'incomparable:context.fixtureSha256', 'incomparable:context.transport',
    'incomparable:context.cache', 'incomparable:context.browser', 'incomparable:context.toolVersion',
    'incomparable:context.targetQps', 'incomparable:context.durationSeconds', 'incomparable:measurement.sent'
  ]));
  assert.equal(result.checks.p95.status, 'not-measured');
});

test('invalid metric, role, count, scope or numeric data are rejected rather than scored', () => {
  const baseline = report('baseline', 2);
  assert.throws(() => compareResDns(baseline, report('baseline', 2)), /incorrect measurement role/);
  assert.throws(() => compareResDns(baseline, report('with-atlas', 2, { metric: 'ws-live-lag-ms' })), /unsupported metric/);
  assert.throws(() => compareResDns(baseline, report('with-atlas', 2, { atlasSourceSha256: 'none' })), /invalid Atlas source/);
  assert.throws(() => compareResDns(baseline, report('with-atlas', 2, { metrics: { otherLost: 1 } })), /inconsistent DNS sample counts/);
  assert.throws(() => compareResDns(baseline, report('with-atlas', 2, { metadata: { source: 'production' } })), /invalid context.source/);
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, '2', 0.0000001]) {
    assert.throws(() => compareResDns(baseline, report('with-atlas', invalid)), /p95Ms must be/);
  }
});

test('short, emulated or Windows results cannot become ARM DNS evidence', () => {
  for (const metadata of [
    { ...native, durationSeconds: 4 },
    { ...native, os: 'win32' },
    { ...native, execution: 'emulated' }
  ]) {
    const sent = metadata.durationSeconds * (metadata.targetQps ?? context.targetQps);
    const metrics = { sent, latencySamples: sent };
    const result = compareResDns(report('baseline', 2, { metadata, metrics }), report('with-atlas', 2, { metadata, metrics }));
    assert.equal(result.status, 'pass');
    assert.equal(result.armDnsEvidence.status, 'not-measured');
    assert.equal(result.m0ReleaseGate, 'not-measured');
  }
});

test('native Pi lab metadata can only nominate one DNS pair, not certify the M0 gate', () => {
  const metrics = { sent: 90_000, latencySamples: 90_000 };
  const baseline = report('baseline', 2, { metadata: native, metrics });
  const candidate = compareResDns(baseline, report('with-atlas', 3, { metadata: native, metrics }));
  assert.deepEqual(candidate.armDnsEvidence, { status: 'candidate', outcome: 'pass', reasons: [] });
  assert.equal(candidate.atlasSourceSha256, sourceSha);
  assert.equal(candidate.m0ReleaseGate, 'not-measured');
  const failed = compareResDns(baseline, report('with-atlas', 3.1, { metadata: native, metrics }));
  assert.equal(failed.armDnsEvidence.outcome, 'fail');
  assert.equal(failed.m0ReleaseGate, 'not-measured');
});

test('CLI reports pass/fail/unmeasured/invalid with distinct exit codes without echoing report content', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-res-dns-fixture-'));
  const baseline = path.join(tmp, 'baseline.json');
  const withAtlas = path.join(tmp, 'with-atlas.json');
  const invalid = path.join(tmp, 'invalid.json');
  t.after(() => {
    for (const file of [baseline, withAtlas, invalid]) fs.unlinkSync(file);
    fs.rmdirSync(tmp);
  });
  fs.writeFileSync(baseline, JSON.stringify(report('baseline', 2)));
  fs.writeFileSync(withAtlas, JSON.stringify(report('with-atlas', 3)));
  fs.writeFileSync(invalid, '{"query": unexpected-fixture-secret}');
  const cli = fileURLToPath(new URL('./compare-res-dns.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(run('--baseline', baseline, '--with-atlas', withAtlas).status, 0);
  assert.equal(run('--baseline', baseline).status, 3);
  assert.equal(run('--baseline', baseline, '--with-atlas', baseline).status, 2);
  const bad = run('--baseline', baseline, '--with-atlas', invalid);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /with-atlas: unable to read/);
  assert.doesNotMatch(bad.stderr, /unexpected-fixture-secret/);
  fs.writeFileSync(withAtlas, JSON.stringify(report('with-atlas', 3.01)));
  const failed = run('--baseline', baseline, '--with-atlas', withAtlas);
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).status, 'fail');
});
