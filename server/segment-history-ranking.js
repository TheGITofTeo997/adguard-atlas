import {normalizeGeographyFilters,compileGeographyEvaluation} from '../public/geography-filters.js';
import {normalizeProviderGroups} from '../public/network-intelligence.js';
import {regionForTerritory} from '../public/territory-regions.js';
import {segmentHistoryFail as fail} from './segment-history-data.js';
import {domainToASCII} from 'node:url';
const H=3600000,clean=v=>typeof v==='string'?v.normalize('NFKC').trim().replace(/\s+/g,' '):'';
const order=(a,b)=>b.hits-a.hits||(a.key<b.key?-1:a.key>b.key?1:0);
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n)||n<0)fail('segment-history-count-budget');return n;};
export function normalizeSegmentHistoryRequest(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['window','filters'].includes(k)))fail('segment-history-invalid-request');
 const window=input.window??'24h',source=input.filters??{};
 if(!['24h','7d'].includes(window)||!source||typeof source!=='object'||Array.isArray(source)||Object.keys(source).some(k=>!['segment','domain','country','asn','provider','status','recordType','excludeLocal'].includes(k)))fail('segment-history-invalid-request');
 let filters;try{const input={...source},root=input.domain==='.';if(root)delete input.domain;else if(input.domain!==undefined){if(typeof input.domain!=='string')throw Error();input.domain=domainToASCII(input.domain.toLowerCase().replace(/\.$/,'')).toLowerCase();if(!input.domain||input.domain.length>253||!/^[a-z0-9_*.-]+$/.test(input.domain)||input.domain.split('.').some(s=>!s||s.length>63))throw Error();}filters={...normalizeGeographyFilters(input),...(root?{domain:'.'}:{})};}catch{fail('segment-history-invalid-request');}
 if(filters.segment&&!/^(?:unassigned|[a-zA-Z0-9][a-zA-Z0-9_-]{0,47})$/.test(filters.segment))fail('segment-history-invalid-request');
 return {window,filters};
}
// Weighted snapshots only. No raw ledger reads, query expansion or current CIDR classification.
export function rankSegmentHistory(current,previous,{request={},groups=[],firstSeen=null,clock=()=>performance.now(),cancelled=()=>false,maxPatterns=2048,maxAssociations=8192,maxRows=128}={}){
 const start=clock(),check=()=>{if(cancelled())fail('segment-history-cancelled');if(clock()-start>50)fail('segment-history-time-budget');};
 check();const {window,filters}=normalizeSegmentHistoryRequest(request);
 try{if(Buffer.byteLength(JSON.stringify(groups))>16384)throw Error();groups=normalizeProviderGroups(groups);}catch{fail('segment-history-config-budget');}
 const providerFor=new Map();for(const g of groups)for(const asn of g.asns)providerFor.set(asn,g);
 let patterns=0,associations=0;const touch=()=>{if(++associations>maxAssociations)fail('segment-history-association-budget');};
 function reduce(history){
  if(!history||!Array.isArray(history.hours)||history.hours.length>168)fail('segment-history-invalid-history');
  const rows=new Map(),domains=new Map(),logical=new Map();let queryCount=0,sourceQueries=0,unknownFilterQueries=0,excludedQueries=0;
  const {domain,...otherFilters}=filters,evaluate=compileGeographyEvaluation(domain==='.'?otherFilters:filters),destinationFilter=['country','asn','provider'].some(k=>Object.hasOwn(filters,k));
  const increment=(map,key,label,weight)=>{if(!map.has(key)){touch();map.set(key,{key,label,hits:0});}map.get(key).hits=add(map.get(key).hits,weight);};
  for(const slot of history.hours)for(const item of slot.rows){
   check();if(++patterns>maxPatterns)fail('segment-history-pattern-budget');
   const {pattern:p,count:w}=item;if(!Number.isSafeInteger(w)||w<1)fail('segment-history-count-budget');sourceQueries=add(sourceQueries,w);
   if(domain==='.'&&p.domain!=='.'){excludedQueries=add(excludedQueries,w);continue;}
   const q={...p.network,domain:p.domain,segment:p.assignment.segmentId??'unassigned'},match=evaluate(q);
   if(match.state==='budget-exceeded')fail('segment-history-answer-budget');
   if(match.state==='unknown'){unknownFilterQueries=add(unknownFilterQueries,w);continue;}
   if(match.state!=='match'){excludedQueries=add(excludedQueries,w);continue;}
   queryCount=add(queryCount,w);const a=p.assignment,logicalKey=JSON.stringify([q.instance,a.segmentId]),key=JSON.stringify([q.instance,a.revision,a.segmentId]);
   logical.set(logicalKey,add(logical.get(logicalKey)??0,w));
   if(!rows.has(key)){if(rows.size>=maxRows)fail('segment-history-row-budget');const {reason,...descriptor}=a;rows.set(key,{key,logicalKey,instance:q.instance,assignment:descriptor,assignmentReasons:{},queries:0,knownFilteringQueries:0,unknownFilteringQueries:0,blockedQueries:0,eligibleQueries:0,locatedQueries:0,unlocatedQueries:0,partialLocationQueries:0,unknownProviderQueries:0,countryHits:0,providerHits:0,privateAnswerQueries:0,inferredAnswerQueries:0,countries:new Map(),providers:new Map()});}
   const row=rows.get(key),{reason,...descriptor}=a;if(JSON.stringify(row.assignment)!==JSON.stringify(descriptor))fail('segment-history-assignment-conflict');
   row.queries=add(row.queries,w);row.assignmentReasons[reason]=add(row.assignmentReasons[reason]??0,w);
   if(!domains.has(p.domain)){touch();domains.set(p.domain,{key:p.domain,hits:0,segments:new Set(),unassignedQueries:0});}
   const domainRow=domains.get(p.domain);domainRow.hits=add(domainRow.hits,w);if(a.status==='assigned')domainRow.segments.add(logicalKey);else domainRow.unassignedQueries=add(domainRow.unassignedQueries,w);
   if(p.filteringKnown!==true){row.unknownFilteringQueries=add(row.unknownFilteringQueries,w);continue;}
   row.knownFilteringQueries=add(row.knownFilteringQueries,w);if(q.filtered){row.blockedQueries=add(row.blockedQueries,w);continue;}row.eligibleQueries=add(row.eligibleQueries,w);
   const destinations=destinationFilter?match.matchingDestinationIndexes.map(i=>q.destinations[i]):q.destinations,countries=new Set(),providers=new Map();
   let geoUnknown=!destinations.length||q.privateAnswers>0||q.inferredAnswers>0,providerUnknown=geoUnknown;
   if(q.privateAnswers)row.privateAnswerQueries=add(row.privateAnswerQueries,w);if(q.inferredAnswers)row.inferredAnswerQueries=add(row.inferredAnswerQueries,w);
   for(const d of destinations){
    check();if(d.provenance==='observed'&&clean(d.geoSource)&&regionForTerritory(d.countryCode))countries.add(d.countryCode.toUpperCase());else geoUnknown=true;
    if(d.provenance!=='observed'||!clean(d.asnSource)){providerUnknown=true;continue;}
    const group=providerFor.get(d.asn),organization=clean(d.organization);
    if(group)providers.set('group:'+group.id,{label:group.name,kind:'configured-group'});else if(organization)providers.set('organization:'+organization,{label:organization,kind:'observed-organization'});else providerUnknown=true;
   }
   const field=countries.size?'locatedQueries':'unlocatedQueries';row[field]=add(row[field],w);if(countries.size&&geoUnknown)row.partialLocationQueries=add(row.partialLocationQueries,w);if(providerUnknown)row.unknownProviderQueries=add(row.unknownProviderQueries,w);
   for(const code of countries){increment(row.countries,code,code,w);row.countryHits=add(row.countryHits,w);}
   for(const [key,info]of providers){increment(row.providers,key,info.label,w);row.providers.get(key).kind=info.kind;row.providerHits=add(row.providerHits,w);}
  }
  return {rows,domains,logical,queryCount,sourceQueries,unknownFilterQueries,excludedQueries};
 }
 const selected=reduce(current),prior=previous?reduce(previous):null,fromMs=current.fromHour*H,toMs=current.toHour*H;
 const readyPrevious=Boolean(previous&&current.missingHours===0&&current.coverage!=='gapped'&&current.observingSince<=previous.fromHour*H&&previous.missingHours===0&&previous.coverage!=='gapped'&&previous.observingSince<=previous.fromHour*H);
 const registry=new Map();
 const segmentRows=[...selected.rows.values()].map(({countries,providers,logicalKey,...row})=>{
  check();const seen=[];let totalNew=0,registryMissing=false;
  if(row.assignment.status==='assigned'&&firstSeen)for(const code of countries.keys()){
   check();const key=JSON.stringify([row.assignment.segmentId,code]);if(!registry.has(key)){touch();registry.set(key,firstSeen(row.assignment.segmentId,code));}
   const value=registry.get(key);if(!value)registryMissing=true;else {if(!Number.isSafeInteger(value.firstHour)||!Number.isSafeInteger(value.lastHour)||value.firstHour<0||value.firstHour>value.lastHour)fail('segment-history-registry-corrupt');if(value.firstHour>=current.fromHour&&value.firstHour<current.toHour){totalNew++;if(seen.length<10)seen.push({code,...value});}}
  }
  const currentQueries=selected.logical.get(logicalKey),previousQueries=prior?.logical.get(logicalKey)??0;
  return {...row,blockedRate:row.knownFilteringQueries?row.blockedQueries/row.knownFilteringQueries:null,distinctCountries:countries.size,countries:[...countries.values()].sort(order).slice(0,10),distinctProviders:providers.size,providers:[...providers.values()].sort(order).slice(0,5),
   previousPeriod:readyPrevious?{state:'ready',scope:'logical-segment-all-revisions',queries:previousQueries,currentQueries,deltaQueries:currentQueries-previousQueries,coverage:previous.coverage,unknownFilterQueries:prior.unknownFilterQueries}:{state:'unavailable',reason:window==='7d'?'outside-retention':'coverage-gap-or-warmup',queries:null},
   newCountries:row.assignment.status!=='assigned'||!firstSeen||registryMissing?{state:'unavailable',reason:row.assignment.status!=='assigned'?'unassigned-source':registryMissing?'registry-missing':'registry-unavailable',count:null}: {state:'observed',scope:'segment-observation-registry',count:totalNew,countries:seen.sort((a,b)=>a.firstHour-b.firstHour||a.code.localeCompare(b.code)),truncated:totalNew>seen.length,warmup:current.observingSince>fromMs,coverage:current.coverage,upstreamFirstEver:false}};
 }).sort((a,b)=>b.queries-a.queries||(a.key<b.key?-1:1));
 const domains=[...selected.domains.values()].map(({segments,...d})=>({...d,namedSegmentCount:segments.size,observedRelation:segments.size>1?'multiple-named-segments':segments.size===1?'one-named-segment':'no-named-segment'})).sort(order).slice(0,20);
 const result={state:'ready',aggregation:'hourly-prepared-segment-pattern',projectionScope:'prepared-observed-source',unit:'query',window,filters,fromMs,toMs,currentHourExcluded:true,coverage:current.coverage,missingHours:current.missingHours,untrackedHours:current.hours.filter(slot=>slot.rows.length&&slot.receiptsTracked===false).length,observingSince:current.observingSince,warmup:current.observingSince>fromMs,upstreamComplete:false,queryCount:selected.queryCount,sourceQueries:selected.sourceQueries,unknownFilterQueries:selected.unknownFilterQueries,excludedQueries:selected.excludedQueries,segmentRows,domains,distinctRequestedDomains:selected.domains.size,providerConfiguration:'request-local',groups};
 check();if(Buffer.byteLength(JSON.stringify(result))>262144)fail('segment-history-output-budget');return result;
}
export function readSegmentDashboard(store,accumulator,input,{groups=[],now=Date.now,cancelled=()=>false,clock=()=>performance.now()}={}){
 const start=clock(),request=normalizeSegmentHistoryRequest(input),to=Math.floor(now()/H),hours=request.window==='7d'?168:24,from=to-hours;
 const check=()=>{if(cancelled())fail('segment-history-cancelled');if(clock()-start>50)fail('segment-history-time-budget');};check();
 accumulator.assertReadable(from,to);const current=store.readHours(from,to);check();let previous=null;
 if(request.window==='24h'){try{accumulator.assertReadable(from-24,from);previous=store.readHours(from-24,from,{maxBytes:2097152-current.readBytes});}catch(error){if(!['segment-history-pending','segment-history-incomplete-hour'].includes(error.code))throw error;}check();}
 if(Buffer.byteLength(JSON.stringify(current))+Buffer.byteLength(JSON.stringify(previous))>2097152)fail('segment-history-read-budget');
 return rankSegmentHistory(current,previous,{request,groups,firstSeen:(...args)=>{check();return store.firstSeen(...args);},cancelled,clock:()=>{check();return clock();}});
}
