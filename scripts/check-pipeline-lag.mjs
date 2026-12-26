import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLiveLagMetrics, parsePipelineArgs } from './bench-pipeline.mjs';

test('full-window percentiles retain early lag after the legacy 10,000-frame window has rolled over', () => {
  const lag = createLiveLagMetrics();
  for (let frame = 0; frame < 1000; frame++) lag.observe(4000);
  for (let frame = 0; frame < 10_000; frame++) lag.observe(10);
  const result = lag.snapshot();
  assert.equal(result.received, 11_000);
  assert.equal(result.lagSamplesRetained, 10_000);
  assert.equal(result.liveLagP95Ms, 10);
  assert.equal(result.liveLagP95Scope, 'last-up-to-10000-received-frames-legacy');
  assert.notEqual(result.liveLagP95Ms, result.liveLagFullWindow.exactP95Ms);
  assert.equal(result.liveLagFullWindow.exactP50Ms, 10);
  assert.equal(result.liveLagFullWindow.exactP95Ms, 4000);
  assert.equal(result.liveLagFullWindow.exactP99Ms, 4000);
  assert.equal(result.liveLagFullWindow.eligibleSamples, 11_000);
});

test('memory stays fixed over a long stream; empty window yields no measurement', () => {
  const lag = createLiveLagMetrics();
  const empty = lag.snapshot();
  assert.equal(empty.liveLagP95Ms, null);
  assert.equal(empty.lagSamplesRetained, 0);
  assert.equal(empty.liveLagFullWindow.eligibleSamples, 0);
  assert.equal(empty.liveLagFullWindow.exactP50Ms, null);
  assert.equal(empty.liveLagFullWindow.exactP95Ms, null);
  assert.equal(empty.liveLagFullWindow.exactP99Ms, null);
  assert.deepEqual(empty.liveLagFullWindow.lowerBoundsMs, { p50: null, p95: null, p99: null });

  for (let frame = 0; frame < 250_000; frame++) lag.observe(frame % 100);
  const full = lag.snapshot().liveLagFullWindow;
  assert.equal(full.receivedSamples, 250_000);
  assert.equal(full.eligibleSamples, 250_000);
  assert.equal(full.storageBytes, empty.liveLagFullWindow.storageBytes);
  assert(full.storageBytes < 512 * 1024);
});

test('reports separate invalid and clock-skew samples; overflow ranks are not falsely capped', () => {
  const lag = createLiveLagMetrics();
  for (let frame = 0; frame < 94; frame++) lag.observe(1200);
  lag.observe(60_000);
  for (let frame = 0; frame < 5; frame++) lag.observe(120_000);
  lag.observe(-5);
  lag.observe(Number.NaN);
  const report = lag.snapshot().liveLagFullWindow;
  assert.equal(report.receivedSamples, 102);
  assert.equal(report.eligibleSamples, 100);
  assert.equal(report.clockSkewSamples, 1);
  assert.equal(report.invalidSamples, 1);
  assert.equal(report.overflowSamples, 5);
  assert.equal(report.exactP50Ms, 1200);
  assert.equal(report.exactP95Ms, 60_000);
  assert.equal(report.exactP99Ms, null);
  assert.deepEqual(report.lowerBoundsMs, { p50: null, p95: null, p99: 60_001 });

  lag.observe(880_000);
  const overflow = lag.snapshot().liveLagFullWindow;
  assert.equal(overflow.exactP95Ms, null);
  assert.equal(overflow.lowerBoundsMs.p95, 60_001);
});

test('CLI argument contract is unchanged and rejects invalid values before runtime dependencies are loaded', () => {
  assert.deepEqual(parsePipelineArgs([]), { profile: 'balanced', duration: 60, qps: 25 });
  assert.deepEqual(parsePipelineArgs(['eco','3600','10']), { profile: 'eco', duration: 3600, qps: 10 });
  assert.deepEqual(parsePipelineArgs(['performance','86400','250']), { profile: 'performance', duration: 86400, qps: 250 });
  assert.throws(() => parsePipelineArgs(['balanced','0','25']), /Duration must be/);
  assert.throws(() => parsePipelineArgs(['balanced','60','251']), /QPS must be/);
  const runner = fileURLToPath(new URL('./bench-pipeline.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [runner,'nonexistent-profile'], { encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Unknown benchmark profile/);
  assert.doesNotMatch(child.stderr, /Cannot find package 'ws'/);
});
