import {SECURITY_RECORD_TYPES as types, SECURITY_AGGREGATION_LIMITS} from './security-aggregation.js';
import {assessSecurityVolume, learnSecurityVolume, normalizeSecurityVolumeBucket,
  normalizeVolumeRule, validateSecurityVolumeBaseline} from './security-volume.js';

// One scope and calendar slot per call. The owner selects the saved slot and supplies
// the current reset epoch. No query names or addresses beyond the existing scope key.
const invalid = () => { throw Error('security-profile-invalid'); };
const count = n => Number.isSafeInteger(n) && n >= 0;
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
const vector = values => Array.isArray(values) && values.length === types.length + 1
  && Array.from(values).every(unit) && values[types.indexOf('UNKNOWN')] === 0 && Math.abs(values.slice(0, -1).reduce((a,b) => a+b, 0) - 1) < 1e-8;

function composition(evidence, queries) {
  const counts = evidence?.recordTypes, domains = evidence?.distinctDomains;
  if (!exact(counts, types) || !types.every(type => count(counts[type]))
      || types.reduce((sum,type) => sum + counts[type], 0) !== queries
      || domains?.method !== 'sha256-hll-256' || !count(domains.unknownQueries)
      || domains.unknownQueries > queries) invalid();
  if (domains.state === 'saturated' && domains.estimate === null) return null;
  if (domains.state !== (domains.unknownQueries ? 'partial-estimate' : 'estimate')
      || !count(domains.estimate) || domains.estimate > queries - domains.unknownQueries) invalid();
  if (!queries || counts.UNKNOWN || domains.unknownQueries) return null;
  return [...types.map(type => counts[type] / queries), domains.estimate / queries];
}

export function updateBehaviorProfile(record, saved = null, {epoch, rule = {}, unresolved = false} = {}) {
  const config = normalizeVolumeRule(rule);
  const bucket = normalizeSecurityVolumeBucket(record?.bucket, config);
  if (typeof unresolved !== 'boolean' || !count(epoch) || !epoch || bucket.queries > SECURITY_AGGREGATION_LIMITS.events) invalid();
  const values = composition(record.evidence, bucket.queries);
  if (saved !== null && (!exact(saved, ['version','epoch','volume','expected','last'])
      || saved.version !== 1 || !count(saved.epoch) || !saved.epoch || saved.epoch > epoch)) invalid();
  const prior = saved?.epoch === epoch ? saved : null;
  if (prior && (!vector(prior.expected) || !vector(prior.last)
      || !validateSecurityVolumeBaseline(prior.volume, bucket, config)
      || !prior.volume.lastQueries || prior.volume.lastQueries > SECURITY_AGGREGATION_LIMITS.events
      || prior.last.some(n => Math.abs(n * prior.volume.lastQueries - Math.round(n * prior.volume.lastQueries)) > 1e-8)
      || Buffer.byteLength(JSON.stringify(prior)) > 4096)) invalid();
  const baseline = prior?.volume ?? null;
  if (baseline?.lastMs === bucket.toMs) {
    if (!values || baseline.lastQueries !== bucket.queries || values.some((n,i) => n !== prior.last[i]))
      throw Error('security-profile-sample-conflict');
    return {state:prior, trained:false, reason:'duplicate', evidence:null};
  }
  const volume = assessSecurityVolume(bucket, baseline, {rule:config, unresolved});
  const result = {state:prior, trained:false, reason:volume.reason, volume, evidence:null};
  if (['gap','delayed','backfill'].includes(volume.state)) return result;
  if (!values) return {...result, reason:bucket.queries ? 'incomplete-composition' : 'empty-composition'};
  const mature = volume.expected !== null;
  const delta = i => mature ? values[i] - prior.expected[i] : null;
  // Composition is descriptive. Only the volume rule owns alert thresholds.
  result.evidence = {
    recordTypes: Object.fromEntries(types.map((type,i) => [type, {
      observed:record.evidence.recordTypes[type], share:values[i],
      expectedShare:mature ? prior.expected[i] : null, deltaShare:delta(i)
    }])),
    domains:{method:'sha256-hll-256', observedEstimate:record.evidence.distinctDomains.estimate,
      shareEstimate:values.at(-1), expectedShareEstimate:mature ? prior.expected.at(-1) : null,
      deltaShareEstimate:delta(types.length)},
    completeTraffic:false
  };
  if (volume.candidate) return result;
  const learned = learnSecurityVolume(bucket, baseline, {rule:config, unresolved});
  if (!learned.trained) return {...result, reason:learned.reason};
  const expected = learned.state.samples === 1 ? values : values.map((value,i) =>
    prior.expected[i] + config.alpha * (value - prior.expected[i]));
  const state = {version:1, epoch, volume:learned.state, expected, last:values};
  if (Buffer.byteLength(JSON.stringify(state)) > 4096) invalid();
  return {...result, state, trained:true, reason:learned.reason};
}
