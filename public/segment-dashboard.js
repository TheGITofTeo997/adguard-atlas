import { normalizeSegmentAssignment } from './network-segment-live.js';
import { normalizeProviderGroups } from './network-intelligence.js';
import { regionForTerritory } from './territory-regions.js';
const clean=(value,max=128)=>typeof value==='string'&&value.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(value)?value.normalize('NFKC').trim().replace(/\s+/g,' '):'';
const order=(a,b)=>b.hits-a.hits||(a.key<b.key?-1:a.key>b.key?1:0);
export function buildSegmentDashboard(snapshot,{groups=[],clock=()=>performance.now(),timeBudgetMs=50,maxRows=128,maxAssociations=8192}={}) {
 const start=clock(),fail=reason=>({state:'unavailable',reason});
 if(!snapshot||!Array.isArray(snapshot.queries)||snapshot.queries.length>1000)return fail('query-budget');
 const groupFor=new Map();let configured;
 try{configured=normalizeProviderGroups(groups);}catch{return fail('invalid-provider-groups');}
 for(const group of configured)for(const asn of group.asns)groupFor.set(asn,group);
 const rows=new Map(),domains=new Map(),ids=new Set();let unknownSegmentQueries=0,unknownDomainQueries=0,associations=0;
 function increment(map,key,label){if(!map.has(key)){associations++;if(associations>maxAssociations)throw Error('association-budget');map.set(key,{key,label,hits:0});}map.get(key).hits++;}
 try {
  for(const record of snapshot.queries){
   if(clock()-start>timeBudgetMs)return fail('time-budget');
   const query=record.query;if(!query||typeof record.id!=='string'||ids.has(record.id))return fail('invalid-query');ids.add(record.id);
   let assignment;try{assignment=normalizeSegmentAssignment(query.segmentAssignment);}catch{return fail('invalid-assignment');}
   const instance=typeof query.instance==='string'&&query.instance.length<=128&&query.instance.trim()&&!/[\p{Cc}\p{Cf}]/u.test(query.instance)?query.instance:null;if(!instance)return fail('invalid-instance');
   const logical=assignment?.status==='assigned'?JSON.stringify([instance,assignment.segmentId]):null;
   const rawDomain=query.domain,domain=typeof rawDomain==='string'&&rawDomain.length<=253&&!/[\s\p{Cc}\p{Cf}]/u.test(rawDomain)?rawDomain.toLowerCase().replace(/\.$/,''):'';
   if(domain){
    if(!domains.has(domain))domains.set(domain,{key:domain,hits:0,segments:new Set(),unassignedQueries:0,unclassifiedQueries:0});
    const d=domains.get(domain);d.hits++;if(logical)d.segments.add(logical);else if(assignment)d.unassignedQueries++;else d.unclassifiedQueries++;
   }else unknownDomainQueries++;
   if(!assignment){unknownSegmentQueries++;continue;}
   const key=JSON.stringify([instance,assignment.revision,assignment.segmentId]);const {reason,...descriptor}=assignment;
   if(!rows.has(key)){
    if(rows.size>=maxRows)return fail('segment-row-budget');
    rows.set(key,{key,instance,assignment:descriptor,assignmentReasons:{},queries:0,blockedQueries:0,knownFilteringQueries:0,unknownFilteringQueries:0,eligibleQueries:0,
     locatedQueries:0,unlocatedQueries:0,partialLocationQueries:0,unknownProviderQueries:0,countryHits:0,providerHits:0,countries:new Map(),providers:new Map()});
   }
   const row=rows.get(key);if(JSON.stringify(row.assignment)!==JSON.stringify(descriptor))return fail('inconsistent-assignment');row.queries++;row.assignmentReasons[reason]=(row.assignmentReasons[reason]??0)+1;
   if(query.filteringKnown!==true||typeof query.filtered!=='boolean'){row.unknownFilteringQueries++;continue;}
   row.knownFilteringQueries++;if(query.filtered){row.blockedQueries++;continue;}row.eligibleQueries++;
   if(!Array.isArray(record.messages)||record.messages.length>64)return fail('answer-budget');
   const countries=new Set(),providers=new Map();let geoUnknown=!record.messages.length,providerUnknown=!record.messages.length;
   for(const [index,message]of record.messages.entries()){
    if(index%16===0&&clock()-start>timeBudgetMs)return fail('time-budget');
    const destination=message.destination,observed=message.data?.provenance==='observed';
    if(observed&&clean(destination?.geoSource)&&regionForTerritory(destination?.countryCode))countries.add(destination.countryCode.toUpperCase());else geoUnknown=true;
    if(!observed||!clean(destination?.asnSource)){providerUnknown=true;continue;}
    const group=groupFor.get(destination.asn),organization=clean(destination.organization);
    if(group)providers.set('group:'+group.id,{label:group.name,kind:'configured-group'});
    else if(organization)providers.set('organization:'+organization,{label:organization,kind:'observed-organization'});
    else providerUnknown=true;
   }
   if(countries.size)row.locatedQueries++;else row.unlocatedQueries++;
   if(countries.size&&geoUnknown)row.partialLocationQueries++;
   if(providerUnknown)row.unknownProviderQueries++;
   for(const code of countries){increment(row.countries,code,code);row.countryHits++;}
   for(const [provider,info]of providers){increment(row.providers,provider,info.label);row.providers.get(provider).kind=info.kind;row.providerHits++;}
  }
 }catch(error){return fail(error.message==='association-budget'?'association-budget':'invalid-query');}
 const output=[...rows.values()].map(({countries,providers,...row})=>({...row,blockedRate:row.knownFilteringQueries?row.blockedQueries/row.knownFilteringQueries:null,
  distinctCountries:countries.size,countries:[...countries.values()].sort(order).slice(0,10),distinctProviders:providers.size,providers:[...providers.values()].sort(order).slice(0,5),
  newCountries:null,previousPeriod:null})).sort((a,b)=>b.queries-a.queries||(a.key<b.key?-1:a.key>b.key?1:0));
 const domainRows=[...domains.values()].map(({segments,...d})=>({...d,namedSegmentCount:segments.size,observedRelation:segments.size>1?'multiple-named-segments':segments.size===1?'one-named-segment':'no-named-segment'})).sort(order);
 const diagnostics=Object.fromEntries(['unknown','excluded','pending','incomplete','omitted','evicted'].map(key=>[key,Number.isSafeInteger(snapshot[key])&&snapshot[key]>=0?snapshot[key]:0]));
 const result={state:'ready',scope:'filtered-retained-live-queries',coverage:'partial',unit:'query',queryCount:snapshot.queries.length,unknownSegmentQueries,unknownDomainQueries,
  segmentRows:output,distinctRequestedDomains:domains.size,domains:domainRows.slice(0,20),providerGroupSource:'browser-asn-assignments-else-observed-organization',diagnostics,
  newCountries:null,previousPeriod:null,unavailableReason:'live-window-has-no-period-comparison'};
 if(clock()-start>timeBudgetMs)return fail('time-budget');
 if(new TextEncoder().encode(JSON.stringify(result)).length>262144)return fail('result-byte-budget');
 return result;
}
