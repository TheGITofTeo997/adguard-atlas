const MINUTE_MS = 60_000;
const TOP_COUNTRIES = 20;
const MAX_RANGE_ROWS = 50_000;
const WINDOWS = { '24h': 24 * 60, '7d': 7 * 24 * 60 };
const ROUTE = '/api/v1/geography/countries';

// Drive the capped read by the leading minute column of the existing primary key.
// Count the capped range before grouping: exceeding the cap yields no partial ranking.
export const COUNTRY_RANKING_SQL = `
  WITH bounded AS MATERIALIZED (
    SELECT minute, instance, country, hits FROM country_rollups
    WHERE minute >= $previousFrom AND minute < $currentTo
    ORDER BY minute, instance, country
    LIMIT $scanLimit
  ),
  scanned AS (SELECT count(*) AS rowsRead FROM bounded),
  countries AS MATERIALIZED (
    SELECT country,
      sum(CASE WHEN minute >= $currentFrom THEN hits ELSE 0 END) AS currentHits,
      sum(CASE WHEN minute < $currentFrom THEN hits ELSE 0 END) AS previousHits
    FROM bounded
    WHERE (SELECT rowsRead FROM scanned) < $scanLimit
      AND instance = $instance AND hits > 0
      AND length(trim(country)) BETWEEN 1 AND 96 AND lower(trim(country)) != 'unknown'
    GROUP BY country
  ),
  totals AS (
    SELECT coalesce(sum(currentHits), 0) AS currentTotal,
      coalesce(sum(previousHits), 0) AS previousTotal FROM countries
  ),
  top AS (
    SELECT country, currentHits, previousHits FROM countries WHERE currentHits > 0
    ORDER BY currentHits DESC, country COLLATE BINARY ASC LIMIT ${TOP_COUNTRIES}
  )
  SELECT scanned.rowsRead, totals.currentTotal, totals.previousTotal,
    top.country, top.currentHits, top.previousHits FROM scanned CROSS JOIN totals
    LEFT JOIN top ON 1 ORDER BY top.currentHits DESC, top.country COLLATE BINARY ASC
`;

function hasOverlap(gap, fromMs, toMs) {
  if (!Number.isFinite(gap?.from) || !Number.isFinite(gap?.to) || gap.to < gap.from) return false;
  if (gap.from === gap.to) return gap.from >= fromMs && gap.from < toMs;
  return gap.from < toMs && gap.to > fromMs;
}

function interval(from, to, totalHits, gaps, defaultCoverage) {
  const fromMs = from * MINUTE_MS, toMs = to * MINUTE_MS;
  const knownGapCount = gaps.filter(gap => hasOverlap(gap, fromMs, toMs)).length;
  return { fromMs, toMs, totalHits, coverage: knownGapCount ? 'gapped' : defaultCoverage, knownGapCount };
}

function share(hits, total) {
  return total > 0 ? hits / total : null;
}

function isWindow(value) {
  return typeof value === 'string' && Object.hasOwn(WINDOWS, value);
}

export function createCountryRanking({ analyticsStore, instance, now = Date.now, maxRangeRows = MAX_RANGE_ROWS }) {
  if (!Number.isSafeInteger(maxRangeRows) || maxRangeRows < 1 || maxRangeRows > MAX_RANGE_ROWS) {
    throw new TypeError('Invalid geography range budget');
  }
  let query;
  const cache = new Map();

  return window => {
    if (!isWindow(window)) throw new TypeError('Invalid geography window');
    const currentTo = Math.floor(now() / MINUTE_MS);
    const cached = cache.get(window);
    if (cached?.currentTo === currentTo) return cached.result;
    const currentFrom = currentTo - WINDOWS[window];
    const previousFrom = currentFrom - WINDOWS[window];
    query ??= analyticsStore.db.prepare(COUNTRY_RANKING_SQL);
    const ranked = query.all({
      $previousFrom: previousFrom, $currentFrom: currentFrom, $currentTo: currentTo,
      $instance: instance, $scanLimit: maxRangeRows + 1
    });
    const { rowsRead, currentTotal, previousTotal } = ranked[0];
    if (rowsRead > maxRangeRows) {
      cache.set(window, { currentTo, result: null });
      return null;
    }
    const saved = analyticsStore.state(instance);
    const gaps = Array.isArray(saved?.gaps) ? saved.gaps.slice(-100) : [];
    const result = {
      window, unit: 'observed-country-hit', unknownHits: null, currentMinuteExcluded: true,
      current: interval(currentFrom, currentTo, currentTotal, gaps, 'partial'),
      previous: interval(previousFrom, currentFrom, previousTotal, gaps, 'unverified'),
      rows: ranked.filter(row => row.country !== null).map(({ country, currentHits, previousHits }) => ({
        country, currentHits, previousHits, currentShare: share(currentHits, currentTotal),
        previousShare: share(previousHits, previousTotal), deltaHits: currentHits - previousHits
      }))
    };
    cache.set(window, { currentTo, result });
    return result;
  };
}

export function registerGeographyRoutes(app, { enabled = false, analyticsStore = null, instance } = {}) {
  const available = enabled === true && analyticsStore != null && typeof instance === 'string' && instance !== '';
  let rank;
  app.head(ROUTE, (_req, res) => {
    if (available && analyticsStore.networkHistory) res.set('X-Atlas-Network-History', '1');
    if (available && analyticsStore.firstSeen) res.set('X-Atlas-First-Seen', '1');
    if (available && analyticsStore.liveFiltersEnabled) res.set('X-Atlas-Live-Filters', '1');
    if (available && analyticsStore.inspectorEnabled) res.set('X-Atlas-Inspector', '1');
    if (available && analyticsStore.continents) res.set('X-Atlas-Continents', '1');
    // Explicit, before GET: capability probing never prepares/executes SQL.
    res.set('Cache-Control', 'no-store').status(available ? 204 : 404).end();
  });
  app.get(ROUTE, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!available) return res.status(404).json({ error: 'geography-unavailable' });
    const params = req.query ?? {};
    const window = params.window ?? '24h';
    if (!isWindow(window) || Object.keys(params).some(key => key !== 'window')) {
      return res.status(400).json({ error: 'invalid-geography-window' });
    }
    try {
      rank ??= createCountryRanking({ analyticsStore, instance });
      const result = rank(window);
      if (result === null) return res.status(503).json({ error: 'geography-query-budget' });
      return res.json(result);
    } catch {
      console.error('Geography country ranking unavailable');
      return res.status(500).json({ error: 'geography-unavailable' });
    }
  });
}

export function registerContinentRoutes(app, projection) {
  const route = '/api/v1/geography/continents';
  app.head(route, (_req, res) => {
    res.set('Cache-Control', 'no-store').status(projection ? 204 : 404).end();
  });
  app.get(route, (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!projection) return res.status(404).json({ error: 'geography-unavailable' });
    const window = req.query.window ?? '24h';
    if (!isWindow(window) || Object.keys(req.query).some(key => key !== 'window')) {
      return res.status(400).json({ error: 'invalid-geography-window' });
    }
    try {
      const result = projection.snapshot(window);
      if (result) return res.json(result);
    } catch { /* Do not expose storage details. */ }
    return res.status(503).json({ error: 'continents-unavailable' });
  });
}

export function registerCountryFirstSeenRoutes(app,registry){
  const route='/api/v1/geography/first-seen';
  app.head(route,(_req,res)=>res.set('Cache-Control','no-store').status(registry?204:404).end());
  app.get(route,(req,res)=>{
    res.set('Cache-Control','no-store');
    if(!registry)return res.status(404).json({error:'first-seen-disabled'});
    if(Object.keys(req.query??{}).length)return res.status(400).json({error:'unsupported-first-seen-filter'});
    try{return res.json(registry.snapshot());}catch{return res.status(503).json({error:'first-seen-unavailable'});}
  });
}
