import { DatabaseSync } from 'node:sqlite';
import { normalizeGeographyFilters, compileGeographyFilters, compileGeographyEvaluation } from '../public/geography-filters.js';
import { regionForTerritory } from './territory-regions.js';
import { isPublicAddress } from './ip-address.js';
import { isIP } from 'node:net';

export const DETAIL_LIMITS = Object.freeze({ events: 2048, answers: 8192, perEvent: 64,
  bytes: 2 * 1024 ** 2, payload: 16384, destination: 4096, durationMs: 50, output: 512 * 1024 });
export const DETAIL_SQL = Object.freeze({
  ids: 'SELECT id,timestamp_ms FROM dns_events INDEXED BY events_time WHERE instance=? AND timestamp_ms>=? AND timestamp_ms<? ORDER BY timestamp_ms,id LIMIT 2049',
  event: 'SELECT enriched,octet_length(payload) bytes,CASE WHEN octet_length(payload)<=16384 THEN payload END payload FROM dns_events WHERE id=?',
  answers: 'SELECT ip,provenance,octet_length(destination) bytes,CASE WHEN octet_length(destination)<=4096 THEN destination END destination FROM dns_answers WHERE event_id=? ORDER BY ip,provenance LIMIT 65'
});
export class DetailError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new DetailError(code); };
const source = value => typeof value === 'string' && value.trim().length > 0;
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const increment = (map, values) => { for (const value of new Set(values)) map.set(value, (map.get(value) ?? 0) + 1); };
const ranking = map => [...map].map(([value,hits]) => ({ value,hits })).sort((a,b) => b.hits-a.hits || String(a.value).localeCompare(String(b.value))).slice(0,20);

// This function belongs in the detail worker, never on the HTTP/collector thread.
export function readGeographyDetail(file, input, { clock = performance.now.bind(performance), cancelled = () => false,
  limits = DETAIL_LIMITS, onSnapshot = () => {} } = {}) {
  const filters = normalizeGeographyFilters(input);
  if (!filters.instance || filters.fromMs === undefined || filters.toMs === undefined) fail('invalid-detail-window');
  if (filters.segment !== undefined) fail('unsupported-segment');
  if (filters.toMs - filters.fromMs > 60000) fail('detail-window-budget');
  const started = clock();
  const check = () => { if (cancelled()) fail('detail-cancelled'); if (clock()-started > limits.durationMs) fail('detail-time-budget'); };
  const db = new DatabaseSync(file, { readOnly: true });
  const result = { fromMs: filters.fromMs, toMs: filters.toMs, coverage: 'unknown', recordsComplete: true,
    upstreamComplete: false, matchedQueries: 0, countryHits: 0, denominatorCountryHits: 0, eligibleQueries: 0, locatedQueries: 0,
    unknownQueries: 0, blockedQueries: 0, pendingQueries: 0, localQueries: 0, inferredQueries: 0,
    nxdomainQueries: 0, candidates: 0, answerRows: 0, jsonBytes: 0, log: [] };
  const maps = Object.fromEntries(['countries','asns','providers','clients','domains'].map(k => [k,new Map()]));
  const {country, asn, provider, ...eventFilters} = filters;
  const eventMatches = compileGeographyFilters(eventFilters);
  // Remove absent keys before normalizing the destination-only predicates.
  const destinationInput = Object.fromEntries(Object.entries({country,asn,provider}).filter(([,v])=>v !== undefined));
  const evaluateDestinations = compileGeographyEvaluation(destinationInput);
  const hasDestinationFilter = Object.keys(destinationInput).length > 0;
  try {
    db.exec('PRAGMA query_only=ON;PRAGMA busy_timeout=0;BEGIN');
    const ids = db.prepare(DETAIL_SQL.ids).all(filters.instance, filters.fromMs, filters.toMs);
    check();
    if (ids.length > limits.events) fail('detail-event-budget');
    const saved = db.prepare(`SELECT octet_length(state) bytes,
      CASE WHEN octet_length(state)<=65536 THEN state END state FROM checkpoints WHERE instance=?`).get(filters.instance);
    if (saved?.bytes > 65536) fail('detail-checkpoint-budget');
    const checkpoint = saved ? JSON.parse(saved.state) : null;
    if (checkpoint !== null && (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint))) fail('detail-data-invalid');
    const gaps = checkpoint?.gaps ?? [];
    if (!Array.isArray(gaps) || gaps.length > 100) fail('detail-data-invalid');
    result.knownGapCount = gaps.filter(gap => {
      if (!Number.isFinite(gap?.from) || !Number.isFinite(gap?.to) || gap.to < gap.from) fail('detail-data-invalid');
      return gap.from === gap.to ? gap.from >= filters.fromMs && gap.from < filters.toMs :
        gap.from < filters.toMs && gap.to > filters.fromMs;
    }).length;
    if (result.knownGapCount) result.coverage = 'gapped';
    result.filterUnknownQueries = 0;
    result.noAnswerQueries = 0;
    result.partiallyLocatedQueries = 0;
    result.coverageCategoriesOverlap = true;
    result.trend = null;
    result.trendUnavailableReason = 'upstream-coverage-unverified';
    onSnapshot(db);
    const getEvent = db.prepare(DETAIL_SQL.event), getAnswers = db.prepare(DETAIL_SQL.answers);
    result.candidates = ids.length;
    for (const {id,timestamp_ms} of ids) {
      check();
      const raw = getEvent.get(id);
      if (raw.bytes > limits.payload || raw.payload === null) fail('detail-payload-budget');
      result.jsonBytes += raw.bytes;
      if (result.jsonBytes > limits.bytes) fail('detail-byte-budget');
      const p = JSON.parse(raw.payload);
      if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.answer) ||
          !text(p.domain,253) || !text(p.client,128) ||
          !text(p.type,20) || !text(p.status,20) ||
          p.answer.some(ip=>typeof ip !== 'string' || !isIP(ip)) ||
          (p.filtered !== undefined && typeof p.filtered !== 'boolean')) fail('detail-data-invalid');
      const query = {timestampMs:timestamp_ms, instance:filters.instance, client:p.client, domain:p.domain,
        recordType:p.type, status:p.status, filtered:p.filtered};
      const rows = getAnswers.all(id);
      result.answerRows += rows.length;
      if (rows.length > limits.perEvent || p.answer.length > limits.perEvent) fail('detail-answer-budget');
      if (result.answerRows > limits.answers) fail('detail-answer-budget');
      const destinations = [];
      let local = false, inferred = false;
      for (const row of rows) {
        check();
        if ((row.bytes ?? 0) > limits.destination) fail('detail-destination-budget');
        result.jsonBytes += row.bytes ?? 0;
        if (result.jsonBytes > limits.bytes) fail('detail-byte-budget');
        const d = row.destination === null ? null : JSON.parse(row.destination);
        if (d !== null && (typeof d !== 'object' || Array.isArray(d))) fail('detail-data-invalid');
        if (!isIP(row.ip) || !['observed','inferred'].includes(row.provenance)) fail('detail-data-invalid');
        for (const key of ['geoSource','asnSource','organization']) {
          if (d?.[key] != null && !text(d[key],128)) fail('detail-data-invalid');
        }
        if (d?.countryCode != null && (typeof d.countryCode !== 'string' || !/^[a-z]{2}$/i.test(d.countryCode))) fail('detail-data-invalid');
        if (d?.asn != null && (!Number.isInteger(d.asn) || d.asn < 1 || d.asn > 4294967295)) fail('detail-data-invalid');
        inferred ||= row.provenance === 'inferred';
        if (!p.answer.includes(row.ip) || row.provenance !== 'observed') continue;
        if (!isPublicAddress(row.ip)) { local = true; continue; }
        if (d && typeof d === 'object' && !Array.isArray(d)) destinations.push({...d, ip:row.ip, provenance:'observed'});
      }
      check();
      if (!eventMatches(query)) continue;
      if (p.status === 'NXDOMAIN') result.nxdomainQueries++;
      if (!p.answer.length) result.noAnswerQueries++;
      if (local || p.answer.some(ip=>!isPublicAddress(ip))) result.localQueries++;
      if (inferred) result.inferredQueries++;
      if (p.filtered) result.blockedQueries++;
      if (!raw.enriched) result.pendingQueries++;
      const usable = !p.filtered && raw.enriched ? destinations : [];
      const located = usable.filter(d => source(d.geoSource) && regionForTerritory(d.countryCode));
      if (!p.filtered) {
        result.denominatorCountryHits += new Set(located.map(d=>d.countryCode.toUpperCase())).size;
        result.eligibleQueries++;
        if (located.length) result.locatedQueries++;
        if (located.length && new Set(located.map(d=>d.ip)).size < new Set(p.answer).size) result.partiallyLocatedQueries++;
        if (!located.length || new Set(located.map(d=>d.ip)).size < new Set(p.answer).size) result.unknownQueries++;
      }
      const evaluation = evaluateDestinations({...query,destinations:usable});
      if (evaluation.state === 'budget-exceeded') fail('detail-answer-budget');
      if (hasDestinationFilter && evaluation.state === 'unknown') result.filterUnknownQueries++;
      if (hasDestinationFilter && evaluation.state !== 'match') continue;
      const selected = hasDestinationFilter ? evaluation.matchingDestinationIndexes.map(index=>usable[index]) : usable;
      result.matchedQueries++;
      increment(maps.countries, selected.filter(d=>source(d.geoSource)&&regionForTerritory(d.countryCode)).map(d=>d.countryCode.toUpperCase()));
      increment(maps.asns, selected.filter(d=>source(d.asnSource)&&Number.isInteger(d.asn)&&d.asn>0).map(d=>d.asn));
      increment(maps.providers, selected.filter(d=>source(d.asnSource)&&source(d.organization)).map(d=>d.organization));
      increment(maps.clients,[p.client]); increment(maps.domains,[p.domain]);
      if (result.log.length < 50) result.log.push({id,timestampMs:timestamp_ms,domain:p.domain,client:p.client});
    }
    result.countryHits = [...maps.countries.values()].reduce((a,b)=>a+b,0);
    for (const [key,map] of Object.entries(maps)) result[key]=ranking(map);
    result.rankingTruncated = Object.fromEntries(Object.entries(maps).map(([key,map])=>[key,map.size > 20]));
    result.logTruncated = result.matchedQueries > result.log.length;
    check();
    if (Buffer.byteLength(JSON.stringify(result)) > limits.output) fail('detail-output-budget');
    return result;
  } catch (error) {
    if (error instanceof DetailError || error instanceof TypeError) throw error;
    fail('detail-unavailable');
  } finally {
    try { if (db.isTransaction) db.exec('ROLLBACK'); } finally { db.close(); }
  }
}
