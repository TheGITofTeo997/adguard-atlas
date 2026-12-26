// Mounted behind the app's session middleware; JSON parser supplied by the host.
export function registerNetworkSegmentRoutes(app, { enabled = false, settings = null, json }) {
 const base = '/api/v1/network/segments';
 const available = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!enabled) return res.status(404).json({ error: 'segments-disabled' });
  if (!settings) return res.status(503).json({ error: 'segments-unavailable' });
  next();
 };
 const input = (req, res, next) => {
  try {
   const origin = req.headers.origin;
   if (req.headers['sec-fetch-site'] === 'cross-site') throw Error();
   if (origin) { const url = new URL(origin); if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || ![req.headers.host, req.host].includes(url.host)) throw Error(); }
  } catch { return res.status(403).json({ error: 'forbidden' }); }
  if (!req.is('application/json')) return res.status(415).json({ error: 'json-required' });
  json(req, res, error => error ? res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: error.type === 'entity.too.large' ? 'segment-body-budget' : 'invalid-segment-json' }) : next());
 };
 const change = (allowed, perform) => (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k)) || allowed.some(k => !Object.hasOwn(body, k))) return res.status(400).json({ error: 'invalid-segment-request' });
  try { res.json(perform(req)); }
  catch (error) {
   const code = error.code;
   if (code === 'segment-revision-conflict') return res.status(409).json({ error: code });
   if (code === 'segment-not-found') return res.status(404).json({ error: code });
   if (typeof code === 'string' && /^(invalid-|ambiguous-segment-|duplicate-segment-|segment-.*budget$)/.test(code)) return res.status(400).json({ error: code });
   res.status(503).json({ error: 'segment-save-failed' });
  }
 };
 app.get(base, available, (_req, res) => res.json(settings.snapshot()));
 app.post(base, available, input, change(['revision', 'segment'], req => settings.create(req.body.segment, req.body.revision)));
 app.put(base, available, input, change(['revision', 'config'], req => settings.replace(req.body.config, req.body.revision)));
 app.patch(base + '/:id', available, input, change(['revision', 'patch'], req => settings.update(req.params.id, req.body.patch, req.body.revision)));
 app.delete(base + '/:id', available, input, change(['revision'], req => settings.remove(req.params.id, req.body.revision)));
}
