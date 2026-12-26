import { normalizeGeographyFilters } from '../public/geography-filters.js';

export function registerGeographyDetailRoutes(app, { service = null, instance, now = Date.now } = {}) {
  const route = '/api/v1/geography/detail';
  app.head(route, (_req,res) => res.set('Cache-Control','no-store').status(service ? 204 : 404).end());
  app.get(route, async (req,res) => {
    res.set('Cache-Control','no-store');
    if (!service) return res.status(404).json({error:'detail-disabled'});
    let filters;
    try {
      const raw = req.query ?? {};
      if (Object.values(raw).some(value=>typeof value !== 'string')) throw TypeError();
      const {seconds, ...input} = raw;
      if (seconds !== undefined && !['10','30'].includes(seconds)) throw TypeError();
      if (seconds !== undefined && ('fromMs' in input || 'toMs' in input)) throw TypeError();
      if('excludeLocal' in input){
        if(!['true','false'].includes(input.excludeLocal))throw TypeError();
        input.excludeLocal=input.excludeLocal==='true';
      }
      for (const key of ['fromMs','toMs','asn']) {
        if (key in input) {
          if (!/^\d{1,16}$/.test(input[key])) throw TypeError();
          input[key]=Number(input[key]);
        }
      }
      if ('instance' in input && input.instance !== instance) throw TypeError();
      if (!('fromMs' in input) && !('toMs' in input)) {
        input.toMs=Math.floor(now()/1000)*1000;
        input.fromMs=input.toMs-Number(seconds ?? '30')*1000;
      }
      filters=normalizeGeographyFilters({...input,instance});
      if (filters.fromMs === undefined || filters.toMs === undefined || filters.toMs-filters.fromMs > 60000) throw TypeError();
      if (filters.segment !== undefined) return res.status(400).json({error:'unsupported-segment'});
    } catch { return res.status(400).json({error:'invalid-detail-filter'}); }
    const cancellation=new AbortController();
    const abort=()=>{ if (!res.writableEnded) cancellation.abort(); };
    res.on('close',abort);
    try {
      const response=await service.read(filters,{signal:cancellation.signal});
      if (cancellation.signal.aborted || res.destroyed) return;
      if (response.error) {
        const status=response.error === 'detail-rate-limit' || response.error === 'detail-busy' ? 429 :
          response.error.includes('budget') ? 422 : response.error === 'invalid-detail-filter' ? 400 : 503;
        if (status===429) res.set('Retry-After','60');
        return res.status(status).json({error:response.error});
      }
      return res.json({...response.result,filters});
    } catch { if (!res.destroyed) return res.status(503).json({error:'detail-unavailable'}); }
    finally { res.removeListener('close',abort); }
  });
}
