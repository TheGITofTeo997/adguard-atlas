import express from 'express';

export function registerResourceRoutes(app, settings, storage = () => null, enrichment = () => null) {
  const json = express.json({ limit: '4kb' });
  const sameOrigin = (req, res, next) => {
    if (req.headers.origin) {
      try {
        if (![req.headers.host, req.host].includes(new URL(req.headers.origin).host)) throw new Error();
      } catch { return res.status(403).json({ error: 'forbidden' }); }
    }
    next();
  };
  app.get('/api/resources', (req, res) => res.json({ ...settings.snapshot(), storage: storage(), enrichment: enrichment() }));
  app.post('/api/resources/preview', sameOrigin, json, (req, res) => {
    try { res.json(settings.preview(req.body)); }
    catch (error) { res.status(400).json({ error: error.message }); }
  });
  app.post('/api/resources/apply', sameOrigin, json, (req, res) => {
    try { res.json(settings.apply(req.body?.ticket, req.body?.confirmPruning)); }
    catch (error) {
      console.error('Resource settings update failed:', error.message);
      res.status(409).json({ error: 'Settings could not be saved. Refresh the preview and check the data volume.' });
    }
  });
}
