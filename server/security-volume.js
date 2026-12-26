import {observedClientIdentity, normalizeClientInstance} from './client-identity.js';

// Pure M2A volume contract. No runtime construction, persistence, network, timers or notifications.
// A caller must supply closed incremental buckets, never treat missing traffic as observed zero.
const DAY = 86400000;
export const SECURITY_VOLUME_DEFAULTS = Object.freeze({version: 1, bucketMinutes: 5, factor: 3,
  minDelta: 100, consecutive: 2, warmupDays: 7, minSamples: 24, minDays: 3,
  alpha: 0.125, clip: 6, maxAgeDays: 28});
const fail = code => { throw Object.assign(Error(code), {code}); };
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (v, keys) => {
  if (!plain(v) || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v, k))) fail('security-volume-invalid-record');
};
const count = n => Number.isSafeInteger(n) && n >= 0;
const time = n => count(n) && n <= 8.64e15;
const finite = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
export function normalizeVolumeRule(input = {}) {
  if (!plain(input) || Object.keys(input).some(k => !Object.hasOwn(SECURITY_VOLUME_DEFAULTS, k))) fail('security-volume-invalid-rule');
  const r = {...SECURITY_VOLUME_DEFAULTS, ...input};
  if (r.version !== 1 || ![1, 5, 10, 15, 30, 60].includes(r.bucketMinutes)
      || !finite(r.factor) || r.factor < 2 || r.factor > 20 || !count(r.minDelta) || r.minDelta < 1 || r.minDelta > 1000000
      || !Number.isInteger(r.consecutive) || r.consecutive < 2 || r.consecutive > 6
      || !Number.isInteger(r.warmupDays) || r.warmupDays < 7 || r.warmupDays > 28
      || !Number.isInteger(r.minSamples) || r.minSamples < 3 || r.minSamples > 4096
      || !Number.isInteger(r.minDays) || r.minDays < 3 || r.minDays > 8
      || !finite(r.alpha) || r.alpha < 0.01 || r.alpha > 0.5 || !finite(r.clip) || r.clip < 2 || r.clip > 12
      || r.maxAgeDays !== 28) fail('security-volume-invalid-rule');
  return Object.freeze(r);
}
const ruleKey = r => JSON.stringify(r);
export function normalizeSecurityVolumeScope(instance, scope) {
  normalizeClientInstance(instance); exact(scope, scope?.kind==='segment'?['kind','id','revision']:['kind', 'id']);
  const {kind, id} = scope;
  if (!['instance', 'client', 'segment'].includes(kind)) fail('security-volume-invalid-scope');
  if (kind === 'instance' ? id !== instance : kind === 'client'
    ? observedClientIdentity(instance, id).address !== id
    : typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(id)||!count(scope.revision)) fail('security-volume-invalid-scope');
  return Object.freeze({...scope});
}
export function normalizeSecurityVolumeBucket(input, rule = SECURITY_VOLUME_DEFAULTS) {
  const r = normalizeVolumeRule(rule);
  exact(input, ['instance', 'scope', 'fromMs', 'toMs', 'queries', 'blocked', 'nxdomain', 'coverage', 'collector', 'acquisition', 'closed']);
  const scope = normalizeSecurityVolumeScope(input.instance, input.scope);
  const width = r.bucketMinutes * 60000;
  if (!time(input.fromMs) || !time(input.toMs) || input.fromMs % width || input.toMs - input.fromMs !== width
      || !count(input.queries) || ![input.blocked, input.nxdomain].every(n => n === null || count(n) && n <= input.queries)
      || !['observed', 'gapped', 'unknown'].includes(input.coverage) || !['ready', 'degraded', 'offline'].includes(input.collector)
      || !['live', 'backfill'].includes(input.acquisition) || typeof input.closed !== 'boolean') fail('security-volume-invalid-bucket');
  return Object.freeze({...input, scope});
}
function context(b, r) {
  const date = new Date(b.fromMs), weekend = [0, 6].includes(date.getUTCDay());
  return JSON.stringify([b.instance, b.scope.kind, b.scope.id, ...(b.scope.kind==='segment'?[b.scope.revision]:[]), r.bucketMinutes, date.getUTCHours(), weekend ? 'weekend' : 'weekday']);
}
function baseline(input, b, r) {
  if (input === null) return null;
  exact(input, ['version', 'context', 'ruleKey', 'firstMs', 'lastMs', 'samples', 'days', 'mean', 'deviation', 'lastQueries']);
  if (input.version !== 1 || input.context !== context(b, r) || input.ruleKey !== ruleKey(r)
      || !time(input.firstMs) || !time(input.lastMs) || input.firstMs >= input.lastMs || !count(input.samples) || !input.samples
      || input.firstMs%(r.bucketMinutes*60000)||input.lastMs%(r.bucketMinutes*60000)
      || context({...b,fromMs:input.firstMs},r)!==input.context||context({...b,fromMs:input.lastMs-r.bucketMinutes*60000},r)!==input.context
      || !Array.isArray(input.days) || input.days.length < 1 || input.days.length > 28
      || input.days.length>input.samples||input.days.at(-1)!==Math.floor((input.lastMs-1)/DAY)
      || input.days.some((d, i) => !count(d) || d<Math.floor(input.firstMs/DAY) || d > Math.floor((input.lastMs - 1) / DAY) || d < Math.floor((input.lastMs - 1) / DAY) - 27 || i && d <= input.days[i - 1])
      || !finite(input.mean) || input.mean>Number.MAX_SAFE_INTEGER || !finite(input.deviation) || input.deviation>Number.MAX_SAFE_INTEGER || !count(input.lastQueries)
      || Buffer.byteLength(JSON.stringify(input)) > 4096) fail('security-volume-invalid-baseline');
  return input;
}
export function securityVolumeContext(input,rule={}){const r=normalizeVolumeRule(rule);return context(normalizeSecurityVolumeBucket(input,r),r);}
export function validateSecurityVolumeBaseline(input,bucket,rule={}){const r=normalizeVolumeRule(rule);return baseline(input,normalizeSecurityVolumeBucket(bucket,r),r);}
const qualifies = (observed, expected, r) => observed - expected >= r.minDelta && (expected === 0 || observed >= expected * r.factor);
export function assessSecurityVolume(input, saved = null, {rule = {}, previous = null, unresolved = false} = {}) {
  const r = normalizeVolumeRule(rule), b = normalizeSecurityVolumeBucket(input, r), s = baseline(saved, b, r);
  if (typeof unresolved !== 'boolean') fail('security-volume-invalid-control');
  if (s && s.lastMs > b.fromMs) fail('security-volume-out-of-order');
  const recentDays = s?.days.filter(day => day >= Math.floor(b.fromMs / DAY) - 27) ?? [];
  const coverage = {samples: s?.samples ?? 0, sampleCountScope: 'since-reset-ewma-forgetting', distinctDays: recentDays.length,
    firstMs: s?.firstMs ?? null, lastMs: s?.lastMs ?? null, warmupDays: r.warmupDays, minSamples: r.minSamples, minDays: r.minDays,
    completeTraffic: false, calendar: 'UTC-hour-weekday-or-weekend', scope: 'captured-observed-buckets'};
  const output = {version: 1, instance: b.instance, scope: b.scope, fromMs: b.fromMs, toMs: b.toMs,
    bucketMinutes: r.bucketMinutes, observed: b.queries, expected: null, delta: null, ratio: null,
    rule: r, ruleKey: ruleKey(r), baselineCoverage: coverage, candidate: false, streak: 0,
    state: 'observed', reason: 'below-threshold', severity: null, source: 'local-robust-ewma-volume', expectedKind:'ewma-estimate'};
  if (!b.closed) return {...output, state: 'delayed', reason: 'bucket-not-closed'};
  if (b.coverage !== 'observed' || b.collector === 'offline') return {...output, state: 'gap', reason: 'coverage-or-collector-gap'};
  if (b.collector !== 'ready') return {...output, state: 'delayed', reason: 'collector-degraded'};
  if (b.acquisition !== 'live') return {...output, state: 'backfill', reason: 'historical-input-no-alert'};
  if (unresolved) return {...output, state: 'delayed', reason: 'unresolved-anomaly-no-training'};
  if (!s || b.fromMs - s.firstMs < r.warmupDays * DAY || s.samples < r.minSamples || recentDays.length < r.minDays
      || b.fromMs - s.lastMs > r.maxAgeDays * DAY) return {...output, state: 'learning', reason: 'baseline-insufficient-or-stale'};
  const expected = s.mean, candidate = qualifies(b.queries, expected, r);
  let streak = candidate ? 1 : 0;
  if (candidate && previous !== null) {
    if (!plain(previous) || previous.version !== 1 || previous.source !== output.source || previous.ruleKey !== output.ruleKey
        || previous.instance !== b.instance || !plain(previous.scope) || previous.scope.kind !== b.scope.kind || previous.scope.id !== b.scope.id||previous.scope.revision!==b.scope.revision
        || previous.bucketMinutes !== r.bucketMinutes || !time(previous.fromMs) || !time(previous.toMs) || previous.toMs - previous.fromMs !== r.bucketMinutes * 60000
        || previous.expected!==null&&!finite(previous.expected) || !count(previous.observed) || !count(previous.streak) || previous.streak > r.consecutive
        || !['learning','gap','delayed','backfill','observed', 'watch', 'anomalous'].includes(previous.state)
        || typeof previous.candidate!=='boolean'||(previous.candidate?previous.expected===null||!['watch','anomalous'].includes(previous.state)||previous.streak<1||previous.state==='anomalous'&&previous.streak!==r.consecutive||previous.state==='watch'&&previous.streak>=r.consecutive:previous.streak!==0||['watch','anomalous'].includes(previous.state))) fail('security-volume-invalid-previous');
    if (previous.toMs === b.fromMs && previous.candidate === true && ['watch', 'anomalous'].includes(previous.state)
        && qualifies(previous.observed, previous.expected, r) && previous.streak >= 1) streak = Math.min(r.consecutive, previous.streak + 1);
  }
  const ratio=expected>0?b.queries/expected:null;if(ratio!==null&&!Number.isFinite(ratio))fail('security-volume-number-budget');
  return {...output, expected, delta: b.queries - expected, ratio,
    candidate, streak, state: candidate ? streak >= r.consecutive ? 'anomalous' : 'watch' : 'observed',
    reason: candidate ? streak >= r.consecutive ? 'persistent-volume-increase' : 'awaiting-consecutive-bucket' : 'below-threshold',
    severity: candidate && streak >= r.consecutive ? 'medium' : null};
}

// Separate learning operation. Candidate windows, gaps, backfill and unresolved incidents never train.
export function learnSecurityVolume(input, saved = null, {rule = {}, unresolved = false} = {}) {
  const r = normalizeVolumeRule(rule), b = normalizeSecurityVolumeBucket(input, r), s = baseline(saved, b, r);
  if (s && s.lastMs === b.toMs) {
    if (s.lastQueries !== b.queries) fail('security-volume-sample-conflict');
    return {state: s, trained: false, reason: 'duplicate'};
  }
  const assessment = assessSecurityVolume(b, s, {rule: r, unresolved});
  if (assessment.candidate || ['gap', 'delayed', 'backfill'].includes(assessment.state))
    return {state: s, trained: false, reason: assessment.reason};
  const expired = s && b.fromMs - s.lastMs > r.maxAgeDays * DAY, old = expired ? null : s;
  const day = Math.floor(b.fromMs / DAY), days = [...new Set([...(old?.days ?? []).filter(d => d >= day - 27), day])].sort((a, b) => a - b);
  // Clip influence after the initial samples, including warm-up. Never replace expected with a spike.
  const radius = old ? r.clip * Math.max(old.deviation, Math.sqrt(old.mean + 1), 1) : 0;
  const sample = old && old.samples >= 3 ? Math.max(0, Math.min(old.mean + radius, Math.max(old.mean - radius, b.queries))) : b.queries;
  const mean = old ? old.mean + r.alpha * (sample - old.mean) : sample;
  const deviation = old ? old.deviation + r.alpha * (Math.abs(sample - old.mean) - old.deviation) : 0;
  if (old?.samples === Number.MAX_SAFE_INTEGER) fail('security-volume-sample-budget');
  const result = Object.freeze({version: 1, context: context(b, r), ruleKey: ruleKey(r), firstMs: old?.firstMs ?? b.fromMs,
    lastMs: b.toMs, samples: (old?.samples ?? 0) + 1, days: Object.freeze(days), mean, deviation, lastQueries: b.queries});
  return {state: result, trained: true, reason: expired ? 'stale-baseline-restarted' : 'observed-live-sample'};
}
