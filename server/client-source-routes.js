export function registerClientSourceRoutes(app, {enabled = false, sources = null, json} = {}) {
  const route = '/api/v1/network/client-sources';
  const available = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!enabled) return res.status(404).json({error: 'client-source-disabled'});
    if (!sources) return res.status(503).json({error: 'client-source-unavailable'});
    next();
  };
  app.get(route, available, (_req, res) => {
    try { return res.json(sources.reload()); }
    catch { return res.status(503).json({error: 'client-source-unavailable'}); }
  });
  const parse = (req, res, next) => {
    try {
      if (req.headers['sec-fetch-site'] === 'cross-site') throw Error();
      if (req.headers.origin) {
        const origin = new URL(req.headers.origin);
        if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== req.headers.origin || origin.host !== req.headers.host) throw Error();
      }
    } catch { return res.status(403).json({error: 'forbidden'}); }
    if (!req.is('application/json')) return res.status(415).json({error: 'json-required'});
    json(req, res, error => error
      ? res.status(error.type === 'entity.too.large' ? 413 : 400).json({error: 'client-source-invalid-body'}) : next());
  };
  app.put(route, available, parse, (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== 3
        || !['client', 'kind', 'revision'].every(k => Object.hasOwn(b, k))) return res.status(400).json({error: 'client-source-invalid-request'});
    try {
      const snapshot = sources.set(b.client, b.kind, b.revision);
      return res.json({snapshot, sourceAwareness: {state: 'ready', ...sources.resolve(b.client)}});
    } catch (error) {
      const code = error.code;
      if (code === 'client-source-revision-conflict') return res.status(409).json({error: code});
      if (code === 'client-source-storage-deferred') return res.status(503).json({error: code});
      if (typeof code === 'string' && /^client-source-(invalid-[a-z-]+|[a-z-]+budget)$/.test(code)) return res.status(400).json({error: code});
      return res.status(503).json({error: 'client-source-save-failed'});
    }
  });
}

// Current configuration is an overlay, never historical attribution or detection evidence.
export function decorateClientSources(result, view, sources) {
  let resolve = () => ({state: 'unavailable'});
  if (sources) {
    try { sources.reload(); resolve = client => ({state: 'ready', ...sources.resolve(client)}); }
    catch { /* History remains available even if declarations are corrupt. */ }
  }
  try { return view === 'directory'
    ? {...result, rows: result.rows.map(row => ({...row, sourceAwareness: resolve(row.client)}))}
    : {...result, sourceAwareness: resolve(result.client)};
  } catch { return view === 'directory'
    ? {...result, rows: result.rows.map(row => ({...row, sourceAwareness: {state: 'unavailable'}}))}
    : {...result, sourceAwareness: {state: 'unavailable'}}; }
}
