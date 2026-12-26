import { regionForTerritory } from './territory-regions.js';
// Shared, pure contract for future map, inspector and export adapters.
// Match a complete query with all its observed destinations, never one WS frame.
const FIELDS = new Set(['fromMs', 'toMs', 'instance', 'client', 'segment', 'domain', 'recordType', 'status', 'country', 'asn', 'provider', 'excludeLocal']);
const own = (o, k) => Object.hasOwn(o, k);
const string = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

export function normalizeGeographyFilters(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !FIELDS.has(k))) throw TypeError('Invalid geography filters');
  const out = {};
  for (const key of FIELDS) {
    if (!own(input, key)) continue;
    let value = input[key];
    if (key === 'excludeLocal') {
      if(typeof value !== 'boolean')throw TypeError('Invalid local-domain filter');
    } else if (key === 'fromMs' || key === 'toMs') {
      if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) throw TypeError('Invalid filter time');
    } else if (key === 'asn') {
      if (!Number.isInteger(value) || value < 1 || value > 4294967295) throw TypeError('Invalid ASN');
    } else {
      if (!string(value, key === 'domain' ? 253 : 128)) throw TypeError('Invalid filter value');
      if (key === 'country') {
        if (!/^[a-z]{2}$/i.test(value) || !regionForTerritory(value)) throw TypeError('Invalid territory code');
        value = value.toUpperCase();
      }
      if (key === 'recordType' || key === 'status') {
        if (!/^[a-z0-9_]{1,20}$/i.test(value)) throw TypeError('Invalid DNS filter');
        value = value.toUpperCase();
      }
      if (key === 'domain') value = value.toLowerCase().replace(/\.$/, '');
      if (!value) throw TypeError('Empty filter');
    }
    out[key] = value;
  }
  if (own(out, 'fromMs') && own(out, 'toMs') && out.fromMs >= out.toMs) throw TypeError('Invalid filter interval');
  return Object.freeze(out);
}

// Three-valued matching preserves missing evidence. Budget exhaustion is separate.
export function compileGeographyEvaluation(input = {}) {
  const filters=normalizeGeographyFilters(input);
  const destinationKeys=['country','asn','provider'].filter(key=>own(filters,key));
  const answer=(state,missingFields=[],matchingDestinationIndexes=[])=>({state,missingFields:[...new Set(missingFields)],matchingDestinationIndexes});
  return query=>{
    if(!query||typeof query!=='object')return answer('unknown',['query']);
    const missing=[];
    if(filters.excludeLocal){
      if(typeof query.domain!=='string')missing.push('domain');
      else if(/\.(local|lan|home|arpa|internal|localdomain)\.?$/i.test(query.domain))return answer('no-match');
    }
    for(const key of ['fromMs','toMs']){
      if(!own(filters,key))continue;
      if(!Number.isFinite(query.timestampMs)){missing.push('timestampMs');continue;}
      if(key==='fromMs'?query.timestampMs<filters[key]:query.timestampMs>=filters[key])return answer('no-match');
    }
    for(const key of ['instance','client','segment','domain','recordType','status']){
      if(!own(filters,key))continue;
      if(typeof query[key]!=='string'||!query[key]){missing.push(key);continue;}
      let value=query[key];
      if(key==='domain')value=value.toLowerCase().replace(/\.$/,'');
      if(key==='recordType'||key==='status')value=value.toUpperCase();
      if(value!==filters[key])return answer('no-match');
    }
    if(!destinationKeys.length)return answer(missing.length?'unknown':'match',missing);
    if(query.filtered===true)return answer('no-match');
    if(!Array.isArray(query.destinations)||!query.destinations.length)return answer('unknown',[...missing,'destinations']);
    if(query.destinations.length>64)return answer('budget-exceeded');
    const indexes=[],destinationMissing=[];
    for(const [index,d] of query.destinations.entries()){
      if(!d||!d.provenance){destinationMissing.push('provenance');continue;}
      if(d.provenance!=='observed')continue;
      let mismatch=false;const absent=[];
      for(const key of destinationKeys){
        const field={country:'countryCode',asn:'asn',provider:'organization'}[key];
        const origin=key==='country'?'geoSource':'asnSource';
        const validSource=string(d[origin],128)&&d[origin].trim().length>0;
        let value=d[field];
        const validValue=key==='country'?typeof value==='string'&&Boolean(regionForTerritory(value)):
          key==='asn'?Number.isInteger(value)&&value>0&&value<=4294967295:string(value,128);
        if(!validSource||!validValue){absent.push(!validSource?origin:field);continue;}
        if(key==='country')value=value.toUpperCase();
        if(value!==filters[key])mismatch=true;
      }
      if(!mismatch){if(absent.length)destinationMissing.push(...absent);else indexes.push(index);}
    }
    if(indexes.length)return answer(missing.length?'unknown':'match',missing,indexes);
    if(destinationMissing.length)return answer('unknown',[...missing,...destinationMissing]);
    return answer('no-match');
  };
}

// Compatibility adapter. Rich consumers must use the explicit evaluation state.
export function compileGeographyFilters(input = {}) {
  const evaluate=compileGeographyEvaluation(input);
  return query=>evaluate(query).state==='match';
}
