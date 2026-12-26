import { normalizeSegmentAssignment } from './network-segment-live.js';
import { normalizeCountryWatchlist } from './country-watchlist.js';
import { normalizeProviderGroups } from './network-intelligence.js';
import { normalizeGeographyFilters } from './geography-filters.js';
const safe=(value,max=253)=>typeof value==='string'&&value.length<=max?value:null;

// Export the already-rendered snapshot. Never fetch or recompute live data here.
export function serializeLiveGeography({snapshot,filters,capturedAt,providerGroups=[],watchedCountries=[]},maxBytes=2*1024**2){
  if(!snapshot||!Array.isArray(snapshot.queries)||snapshot.queries.length>1000||
    !Number.isSafeInteger(capturedAt)||capturedAt<0)throw TypeError('Invalid live snapshot');
  const normalized=normalizeGeographyFilters(filters);
  const records=snapshot.queries.map(({id,query,messages})=>{
    if(!query||!Array.isArray(messages)||messages.length>64)throw TypeError('Invalid live query');
    return {...(query.segmentAssignment?{segmentAssignment:normalizeSegmentAssignment(query.segmentAssignment)}:{}),id:safe(id,256),instance:safe(query.instance,128),timestampMs:query.timestampMs,
      acquisitionMode:['live','backfill'].includes(query.acquisitionMode)?query.acquisitionMode:'unknown',
      domain:safe(query.domain),client:safe(query.client,128),recordType:safe(query.recordType,20),
      status:safe(query.status,20),filtered:query.filtered===true,filteringKnown:typeof query.filteringKnown==='boolean'?query.filteringKnown:null,
      destinations:messages.map(message=>{
        const d=message.destination;
        return {ip:safe(message.data?.ip,64),provenance:safe(message.data?.provenance,16),
          countryCode:safe(d?.countryCode,2),geoSource:safe(d?.geoSource,128),
          asn:Number.isInteger(d?.asn)?d.asn:null,asnSource:safe(d?.asnSource,128),
          organization:safe(d?.organization,128)};
      })};
  });
  const result={format:'adguard-atlas-live',version:1,capturedAt,filters:normalized,scope:'retained-live-queries',
    coverage:'partial',unit:'query',queryCount:records.length,
    watchedCountries:normalizeCountryWatchlist(watchedCountries),
    providerGroups:normalizeProviderGroups(providerGroups),providerGroupSource:'browser-user-asn-assignments',
    diagnostics:Object.fromEntries(['unknown','excluded','pending','incomplete','omitted','evicted'].map(key=>[key,snapshot[key]??0])),
    records};
  const json=JSON.stringify(result,null,2);
  if(new TextEncoder().encode(json).length>maxBytes)throw Error('Live export exceeds byte budget');
  return json;
}
