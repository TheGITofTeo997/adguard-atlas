import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPE = 'atlas-res-dns-v1';
const METRIC = 'dns-response-latency-nearest-rank-ms';
const NS_PER_MS = 1_000_000;
const MIN_STEADY_QPS = { eco: 10, balanced: 25, performance: 100 };
const ARM_DEVICES = ['raspberry-pi-4', 'raspberry-pi-5'];
const SHA256 = /^[a-f0-9]{64}$/;

// The comparator knows nothing about the network; the caller records the same
// rig, query corpus and settings on both sides. Hashes identify fixture/rig
// configurations without putting IP addresses or private names in reports.
const contextValidators = {
  source: value => ['synthetic-fixture', 'isolated-dns-lab'].includes(value),
  execution: value => ['native', 'emulated', 'fixture'].includes(value),
  os: value => ['linux', 'win32', 'darwin'].includes(value),
  arch: value => ['arm64', 'x64'].includes(value),
  device: value => [...ARM_DEVICES, 'other'].includes(value),
  rigSha256: value => typeof value === 'string' && SHA256.test(value),
  fixtureSha256: value => typeof value === 'string' && SHA256.test(value),
  resolverVersion: isLabel,
  tool: value => ['dnsperf', 'fixture'].includes(value),
  toolVersion: isLabel,
  transport: value => ['udp', 'tcp'].includes(value),
  cache: value => ['cold', 'warm'].includes(value),
  browser: value => ['open', 'closed'].includes(value),
  profile: value => typeof value === 'string' && Object.hasOwn(MIN_STEADY_QPS, value),
  targetQps: value => Number.isSafeInteger(value) && value >= 1 && value <= 250,
  durationSeconds: value => Number.isSafeInteger(value) && value >= 1 && value <= 86_400
};

function isLabel(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+\-]{0,63}$/.test(value);
}
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validate(ok, message) {
  if (!ok) throw new TypeError(message);
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 21_600_000;
}
function asNanoseconds(ms, label) {
  validate(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= 600_000 &&
    Number(ms.toFixed(6)) === ms, `${label}: p95Ms must be 0–600000 ms with at most six decimal places`);
  return Math.round(ms * NS_PER_MS);
}

function normalize(report, role) {
  if (report === undefined || report === null) return { reason: `${role}-missing` };
  validate(isRecord(report), `${role}: expected a JSON object`);
  if (report.realDnsLatency === null && typeof report.scope === 'string' &&
      report.scope.startsWith('Synthetic HTTP upstream,')) return { reason: `${role}-synthetic-pipeline` };

  validate(report.schema === TYPE, `${role}: unsupported measurement schema (expected ${TYPE})`);
  validate(report.role === role, `${role}: incorrect measurement role`);
  validate(report.metric === METRIC, `${role}: unsupported metric/unit/percentile method`);
  validate(isRecord(report.context), `${role}: missing comparable context`);
  for (const [key, isValid] of Object.entries(contextValidators)) {
    validate(isValid(report.context[key]), `${role}: invalid context.${key}`);
  }
  validate(report.context.source !== 'isolated-dns-lab' || report.context.tool === 'dnsperf',
    `${role}: isolated DNS lab requires a DNS measurement tool`);
  if (report.measurement === null) return { reason: `${role}-no-dns-measurement` };
  const atlasSourceSha256 = report.atlasSourceSha256;
  validate(role === 'baseline' ? atlasSourceSha256 === null
    : typeof atlasSourceSha256 === 'string' && SHA256.test(atlasSourceSha256), `${role}: invalid Atlas source SHA256`);
  validate(isRecord(report.measurement), `${role}: missing measurement object (use null if unmeasured)`);
  const { sent, timedOut, otherLost, latencySamples, p95Ms } = report.measurement;
  for (const [key, value] of Object.entries({ sent, timedOut, otherLost, latencySamples })) {
    validate(count(value), `${role}: invalid measurement.${key}`);
  }
  validate(sent === latencySamples + timedOut + otherLost, `${role}: inconsistent DNS sample counts`);
  if (latencySamples === 0) validate(p95Ms === null, `${role}: p95 requires at least one latency sample`);
  const p95Ns = latencySamples === 0 ? null : asNanoseconds(p95Ms, role);
  return { context: report.context, atlasSourceSha256, sent, timedOut, otherLost, p95Ns };
}

function notMeasured(reasons) {
  return {
    status: 'not-measured',
    scope: null,
    reasons,
    checks: {
      p95: { status: 'not-measured' },
      timeouts: { status: 'not-measured' },
      loss: { status: 'not-measured' }
    },
    armDnsEvidence: { status: 'not-measured', reasons },
    m0ReleaseGate: 'not-measured'
  };
}

function compareCount(baseline, withAtlas, sent) {
  if (sent === 0) return { status: 'not-measured' };
  return { status: withAtlas <= baseline ? 'pass' : 'fail', baseline, withAtlas, delta: withAtlas - baseline };
}

export function compareResDns(baselineReport, withAtlasReport) {
  const baseline = normalize(baselineReport, 'baseline');
  const withAtlas = normalize(withAtlasReport, 'with-atlas');
  const unavailable = [baseline.reason, withAtlas.reason].filter(Boolean);
  if (unavailable.length) return notMeasured(unavailable);

  const incompatible = Object.keys(contextValidators)
    .filter(key => baseline.context[key] !== withAtlas.context[key])
    .map(key => `context.${key}`);
  if (baseline.sent !== withAtlas.sent) incompatible.push('measurement.sent');
  if (incompatible.length) return notMeasured(incompatible.map(key => `incomparable:${key}`));

  const { sent, context } = baseline;
  const timeouts = compareCount(baseline.timedOut, withAtlas.timedOut, sent);
  const loss = compareCount(baseline.timedOut + baseline.otherLost, withAtlas.timedOut + withAtlas.otherLost, sent);
  let p95 = { status: 'not-measured' };
  if (baseline.p95Ns !== null && withAtlas.p95Ns !== null) {
    // Scale both sides by ten so the ten-percent boundary is exact even
    // when it is a fractional nanosecond. No floating-point rounding in decisions.
    const deltaNs = withAtlas.p95Ns - baseline.p95Ns;
    const maxDeltaTimesTen = Math.max(10 * NS_PER_MS, baseline.p95Ns);
    p95 = {
      status: deltaNs * 10 <= maxDeltaTimesTen ? 'pass' : 'fail',
      baselineMs: baseline.p95Ns / NS_PER_MS,
      withAtlasMs: withAtlas.p95Ns / NS_PER_MS,
      deltaMs: deltaNs / NS_PER_MS,
      maxAllowedDeltaMs: maxDeltaTimesTen / (10 * NS_PER_MS)
    };
  }
  const checks = { p95, timeouts, loss };
  const statuses = Object.values(checks).map(check => check.status);
  const status = statuses.includes('fail') ? 'fail' : statuses.includes('not-measured') ? 'not-measured' : 'pass';
  const reasons = p95.status === 'not-measured' ? ['missing-valid-latency-samples'] : [];
  const armReasons = [...reasons];
  if (context.source !== 'isolated-dns-lab' || context.execution !== 'native' || context.os !== 'linux' ||
      context.arch !== 'arm64' || !ARM_DEVICES.includes(context.device)) armReasons.push('not-native-raspberry-pi-dns-lab');
  const minQps = MIN_STEADY_QPS[context.profile];
  if (context.durationSeconds < 3600 || context.targetQps < minQps || sent < 3600 * minQps) {
    armReasons.push('below-steady-profile-protocol');
  }
  return {
    status,
    scope: context.source,
    atlasSourceSha256: withAtlas.atlasSourceSha256,
    reasons,
    checks,
    armDnsEvidence: { status: armReasons.length ? 'not-measured' : 'candidate',
      outcome: armReasons.length ? 'not-measured' : status, reasons: armReasons },
    // Even a qualifying input pair covers one DNS case, not an M0/Linux/NAS release.
    m0ReleaseGate: 'not-measured'
  };
}

function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1];
    validate(['--baseline', '--with-atlas'].includes(name) && value && !value.startsWith('--') &&
      !Object.hasOwn(result, name), 'Usage: node scripts/compare-res-dns.mjs [--baseline FILE] [--with-atlas FILE]');
    result[name] = value;
  }
  return result;
}

function readReport(file, role) {
  if (!file) return undefined;
  try {
    const info = fs.statSync(file);
    validate(info.isFile() && info.size <= 1024 * 1024, 'expected a JSON file up to 1 MiB');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Do not echo untrusted report contents, full paths, or JSON parse snippets.
    throw new TypeError(`${role}: unable to read a valid JSON report up to 1 MiB`);
  }
}

function main(args) {
  try {
    const files = parseArgs(args);
    const a = files['--baseline'], b = files['--with-atlas'];
    const baseline = readReport(a, 'baseline'), withAtlas = readReport(b, 'with-atlas');
    if (a && b) {
      let distinct;
      try { distinct = fs.realpathSync(a) !== fs.realpathSync(b); }
      catch { throw new TypeError('Unable to verify that both report files are present'); }
      validate(distinct, 'Baseline and with-Atlas reports must be separate files');
    }
    const result = compareResDns(baseline, withAtlas);
    console.log(JSON.stringify(result, null, 2));
    return { pass: 0, fail: 1, 'not-measured': 3 }[result.status];
  } catch (error) {
    console.error(`Invalid RES comparison: ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
