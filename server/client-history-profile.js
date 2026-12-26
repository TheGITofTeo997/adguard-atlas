import {observedClientIdentity,clientIdentityFail as fail} from './client-identity.js';
import {CLIENT_HOUR as H,CLIENT_HISTORY_LIMITS as L,clientPatternKey} from './client-history-data.js';
import {normalizeSegmentHistoryRequest} from './segment-history-ranking.js';
import {compileGeographyEvaluation} from '../public/geography-filters.js';
import {normalizeProviderGroups} from '../public/network-intelligence.js';
import {regionForTerritory} from '../public/territory-regions.js';

const clean=v=>typeof v==='string'?v.normalize('NFKC').trim().replace(/\s+/g,' '):'';
const order=(a,b)=>b.hits-a.hits||(a.key<b.key?-1:a.key>b.key?1:0);
const add=(a,b)=>{const n=a+b;if(!Number.isSafeInteger(n)||n<0)fail('client-history-count-budget');return n;};
export function normalizeClientProfileRequest(input,instance){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['client','window','filters','includeOpen'].includes(k)))fail('client-history-invalid-request');
 if(input.window==='7d')fail('client-history-outside-retention');
 if(input.includeOpen!==undefined&&typeof input.includeOpen!=='boolean')fail('client-history-invalid-request');
 let client,filters;try{client=observedClientIdentity(instance,input.client).address;filters=normalizeSegmentHistoryRequest({window:input.window??'24h',filters:input.filters}).filters;}catch{fail('client-history-invalid-request');}
 return {client,window:'24h',filters,includeOpen:input.includeOpen??true};
}

// Operates only on validated, scoped snapshots. No raw ledger, DNS or current CIDR classification.
export function rankClientProfile(current,previous,open,{instance,request,groups=[],firstSeen=null,clientRecord=null,clock=()=>performance.now(),cancelled=()=>false,maxPatterns=2048,maxAssociations=8192,maxRows=128}={}){
 const started=clock(),check=()=>{if(cancelled())fail('client-history-cancelled');if(clock()-started>50)fail('client-history-time-budget');};
 check();request=normalizeClientProfileRequest(request,instance);
 try{if(Buffer.byteLength(JSON.stringify(groups))>16384)throw Error();groups=normalizeProviderGroups(groups);}catch{fail('client-history-config-budget');}
 const groupFor=new Map();for(const g of groups)for(const asn of g.asns)groupFor.set(asn,g);
 let patterns=0,associations=0;const touch=()=>{if(++associations>maxAssociations)fail('client-history-association-budget');};
 const {domain,...otherFilters}=request.filters,evaluate=compileGeographyEvaluation(domain==='.'?otherFilters:request.filters),destinationFilter=['country','asn','provider'].some(k=>Object.hasOwn(request.filters,k));
 function reduce(history){
  if(!history||history.client!==request.client||!Array.isArray(history.hours)||history.hours.length>49||!Array.isArray(history.observedHours)||history.observedHours.length>49)fail('client-history-invalid-history');
  if(!Number.isSafeInteger(history.fromHour)||!Number.isSafeInteger(history.toHour)||history.fromHour<0||history.toHour<=history.fromHour||history.toHour-history.fromHour>49||history.observedHours.some(h=>!Number.isSafeInteger(h)||h<history.fromHour||h>=history.toHour)||new Set(history.observedHours).size!==history.observedHours.length)fail('client-history-invalid-history');
  const domains=new Map(),countries=new Map(),asns=new Map(),providers=new Map(),segments=new Map(),activity=new Map(history.observedHours.map(h=>[h,0])),recent=[];
  const totals={queries:0,sourceQueries:0,unknownFilterQueries:0,excludedQueries:0,knownFilteringQueries:0,unknownFilteringQueries:0,blockedQueries:0,eligibleQueries:0,locatedQueries:0,unlocatedQueries:0,partialLocationQueries:0,unknownAsnQueries:0,unknownProviderQueries:0,unavailableSegmentQueries:0};
  const increment=(map,key,label,weight,{bounded=false,source=null,version=null}={})=>{
   if(!map.has(key)){touch();if(bounded&&map.size>=maxRows)fail('client-history-row-budget');map.set(key,{key,label,hits:0,sources:new Set(),versions:new Set()});}
   const row=map.get(key);row.hits=add(row.hits,weight);for(const [field,value]of [['sources',source],['versions',version]])if(value&&!row[field].has(value)){touch();row[field].add(value);}return row;
  };
  const slots=new Set();for(const slot of history.hours){
   check();if(slots.has(slot.hour)||!activity.has(slot.hour)||!Array.isArray(slot.patterns)||slot.patterns.length>512||!Array.isArray(slot.recent)||slot.recent.length>8)fail('client-history-invalid-history');slots.add(slot.hour);
   const selected=new Map();for(const item of slot.patterns){
    check();if(++patterns>maxPatterns)fail('client-history-pattern-budget');const {pattern:p,count:w}=item;
    if(!Number.isSafeInteger(w)||w<1)fail('client-history-count-budget');if(!p||p.client!==request.client||p.network?.instance!==instance||!Number.isSafeInteger(item.firstMs)||!Number.isSafeInteger(item.lastMs)||item.firstMs<slot.hour*H||item.lastMs>=(slot.hour+1)*H||item.firstMs>item.lastMs)fail('client-history-invalid-history');totals.sourceQueries=add(totals.sourceQueries,w);
    if(domain==='.'&&p.domain!=='.'){totals.excludedQueries=add(totals.excludedQueries,w);continue;}
    const q={...p.network,domain:p.domain,segment:p.assignment?p.assignment.segmentId??'unassigned':undefined},match=evaluate(q);
    if(match.state==='budget-exceeded')fail('client-history-answer-budget');if(match.state==='unknown'){totals.unknownFilterQueries=add(totals.unknownFilterQueries,w);continue;}if(match.state!=='match'){totals.excludedQueries=add(totals.excludedQueries,w);continue;}
    selected.set(clientPatternKey(p),p);totals.queries=add(totals.queries,w);activity.set(slot.hour,add(activity.get(slot.hour),w));increment(domains,p.domain,p.domain,w);
    const a=p.assignment,segmentKey=a?JSON.stringify([a.revision,a.segmentId]):'unavailable';if(!segments.has(segmentKey)){touch();if(segments.size>=maxRows)fail('client-history-row-budget');segments.set(segmentKey,{key:segmentKey,assignment:a?Object.fromEntries(Object.entries(a).filter(([k])=>k!=='reason')):null,queries:0,firstMs:item.firstMs,lastMs:item.lastMs});}
    const segment=segments.get(segmentKey);if(a&&JSON.stringify(segment.assignment)!==JSON.stringify(Object.fromEntries(Object.entries(a).filter(([k])=>k!=='reason'))))fail('client-history-assignment-conflict');segment.queries=add(segment.queries,w);segment.firstMs=Math.min(segment.firstMs,item.firstMs);segment.lastMs=Math.max(segment.lastMs,item.lastMs);if(!a)totals.unavailableSegmentQueries=add(totals.unavailableSegmentQueries,w);
    if(p.filteringKnown!==true){totals.unknownFilteringQueries=add(totals.unknownFilteringQueries,w);continue;}totals.knownFilteringQueries=add(totals.knownFilteringQueries,w);if(q.filtered){totals.blockedQueries=add(totals.blockedQueries,w);continue;}totals.eligibleQueries=add(totals.eligibleQueries,w);
    const destinations=destinationFilter?match.matchingDestinationIndexes.map(i=>q.destinations[i]):q.destinations,seenCountries=new Set(),seenAsns=new Map(),seenProviders=new Map();
    let geoUnknown=!destinations.length||q.privateAnswers>0||q.inferredAnswers>0,asnUnknown=geoUnknown,providerUnknown=geoUnknown;
    for(const d of destinations){
     check();touch();if(d.provenance==='observed'&&clean(d.geoSource)&&regionForTerritory(d.countryCode))seenCountries.add(d.countryCode.toUpperCase());else geoUnknown=true;
     if(d.provenance!=='observed'||!clean(d.asnSource)){asnUnknown=true;providerUnknown=true;continue;}
     const validAsn=Number.isInteger(d.asn)&&d.asn>0&&d.asn<=4294967295,source=clean(d.asnSource),version=clean(d.asnVersion)||null,group=validAsn?groupFor.get(d.asn):null,organization=clean(d.organization);
     if(validAsn){const key=String(d.asn),values=seenAsns.get(key)??[];values.push({source,version});seenAsns.set(key,values);}else asnUnknown=true;
     const key=group?'group:'+group.id:organization?'organization:'+organization.toLowerCase():null;
     if(key){const value=seenProviders.get(key)??{label:group?.name??organization,kind:group?'configured-group':'observed-organization',evidence:[]};value.evidence.push({source,version});seenProviders.set(key,value);}else providerUnknown=true;
    }
    const field=seenCountries.size?'locatedQueries':'unlocatedQueries';totals[field]=add(totals[field],w);if(seenCountries.size&&geoUnknown)totals.partialLocationQueries=add(totals.partialLocationQueries,w);if(asnUnknown)totals.unknownAsnQueries=add(totals.unknownAsnQueries,w);if(providerUnknown)totals.unknownProviderQueries=add(totals.unknownProviderQueries,w);
    for(const code of seenCountries)increment(countries,code,code,w,{bounded:true});
    for(const [key,evidence]of seenAsns){increment(asns,key,'AS'+key,w,{bounded:true});for(const e of evidence)increment(asns,key,'AS'+key,0,{bounded:true,...e});}
    for(const [key,value]of seenProviders){const row=increment(providers,key,value.label,w,{bounded:true});row.kind=value.kind;for(const e of value.evidence)increment(providers,key,value.label,0,{bounded:true,...e});}
   }
   for(const event of slot.recent){const p=selected.get(event.patternKey);if(p)recent.push({ticket:event.id,timestampMs:event.timestampMs,domain:p.domain,recordType:p.network.recordType,status:p.network.status,filtered:p.network.filtered,filteringKnown:p.filteringKnown,assignment:p.assignment});}
  }
  const finish=map=>[...map.values()].sort(order).map(({sources,versions,...r})=>({...r,sources:[...sources].sort(),versions:[...versions].sort()}));
  return {totals,domains:finish(domains),countries:finish(countries),asns:finish(asns),providers:finish(providers),segments:[...segments.values()].sort((a,b)=>b.lastMs-a.lastMs||(a.key<b.key?-1:1)),activity,recent};
 }
 const selected=reduce(current),prior=previous?reduce(previous):null,opened=open?reduce(open):null,fromMs=current.fromHour*H,toMs=current.toHour*H;
 const newCountries=[];let registryMissing=!firstSeen;for(const country of selected.countries){check();if(!firstSeen)continue;const row=firstSeen(request.client,country.key);if(!row){registryMissing=true;continue;}if(!Number.isSafeInteger(row.firstMs)||!Number.isSafeInteger(row.lastMs)||row.firstMs<0||row.firstMs>row.lastMs)fail('client-history-registry-corrupt');if(row.firstMs>=fromMs&&row.firstMs<toMs)newCountries.push({code:country.key,...row});}
 newCountries.sort((a,b)=>a.firstMs-b.firstMs||a.code.localeCompare(b.code));
 const ready=Boolean(previous&&current.missingHours===0&&previous.missingHours===0&&current.coverage!=='gapped'&&previous.coverage!=='gapped'&&current.observingSince<=previous.fromHour*H&&previous.observingSince<=previous.fromHour*H&&!selected.totals.unknownFilterQueries&&!prior.totals.unknownFilterQueries);
 const latest=[...(opened?.recent??[]),...selected.recent].sort((a,b)=>b.timestampMs-a.timestampMs||b.ticket-a.ticket),tickets=new Map();for(const event of latest){if(tickets.has(event.ticket))fail('client-history-recent-conflict');tickets.set(event.ticket,event);}
 if(clientRecord&&(clientRecord.client!==request.client||!Number.isSafeInteger(clientRecord.firstMs)||!Number.isSafeInteger(clientRecord.lastMs)||clientRecord.firstMs<0||clientRecord.firstMs>clientRecord.lastMs))fail('client-history-registry-corrupt');
 const activity=Array.from({length:24},(_,i)=>{const hour=current.fromHour+i;return {fromMs:hour*H,toMs:(hour+1)*H,queries:selected.activity.get(hour)??null,captureState:selected.activity.has(hour)?current.coverage==='gapped'?'gapped-observed-snapshot':'observed-snapshot':'missing'};});
 const result={state:'ready',instance,client:request.client,identity:{scope:'observed-address-per-instance',deviceIdentityKnown:false,sharedSourceState:'unknown'},window:'24h',filters:request.filters,period:{fromMs,toMs,currentHourExcluded:true},
  coverage:{state:current.coverage,missingHours:current.missingHours,clientAbsentHours:current.clientAbsentHours,observingSince:current.observingSince,warmup:current.observingSince>fromMs,upstreamComplete:false,absenceProvesDeviceOffline:false,sourceCoverage:current.sourceCoverage??null},
  registry:{record:clientRecord,idleTtlMs:current.registryIdleTtlMs,firstObservationScope:'since-observation-or-idle-expiry'},metrics:{...selected.totals,blockedRate:selected.totals.knownFilteringQueries?selected.totals.blockedQueries/selected.totals.knownFilteringQueries:null},activity,segments:selected.segments,
  rankings:{domains:{distinct:selected.domains.length,rows:selected.domains.slice(0,20)},countries:{distinct:selected.countries.length,rows:selected.countries.slice(0,10)},asns:{distinct:selected.asns.length,rows:selected.asns.slice(0,10)},providers:{distinct:selected.providers.length,rows:selected.providers.slice(0,10)}},providerConfiguration:'request-local',groups,
  previousPeriod:ready?{state:'ready',scope:'captured-query-selection',queries:prior.totals.queries,currentQueries:selected.totals.queries,deltaQueries:selected.totals.queries-prior.totals.queries}:{state:'unavailable',reason:'coverage-gap-warmup-or-unknown-filter',queries:null},
  newCountries:registryMissing?{state:'unavailable',reason:'registry-missing',count:null}:{state:'observed',scope:'client-observation-registry-independent-of-filters',upstreamFirstEver:false,count:newCountries.length,countries:newCountries.slice(0,10),truncated:newCountries.length>10,warmup:current.observingSince>fromMs},
  recent:{state:'observed-samples',selection:'filtered-from-retained-eight-per-client-hour',completeForFilters:false,openHourIncluded:Boolean(open),sourceCoverage:open?.sourceCoverage??null,events:latest.slice(0,8)}};
 check();if(Buffer.byteLength(JSON.stringify(result))>262144)fail('client-history-output-budget');return result;
}

export function readClientProfile(store,accumulator,input,{groups=[],now=Date.now,clock=()=>performance.now(),cancelled=()=>false}={}){
 const started=clock(),check=()=>{if(cancelled())fail('client-history-cancelled');if(clock()-started>50)fail('client-history-time-budget');},request=normalizeClientProfileRequest(input,store.instance),to=Math.floor(now()/H),from=to-24;
 check();if(store.state().owner!==store.runId)fail('client-history-stale-writer');let bytes=0;
 function read(a,b){check();accumulator.assertReadable(a,b);const result=store.readClientHours(request.client,a,b,{maxBytes:L.readBytes-65536-bytes});bytes+=result.readBytes;check();return result;}
 const current=read(from,to);let previous=null,open=null,openReason=request.includeOpen?'no-captured-hour':'not-requested';
 try{previous=read(from-24,from);}catch(error){if(!['client-history-pending','client-history-incomplete-hour'].includes(error.code))throw error;}
 if(request.includeOpen)try{const data=read(to,to+1);if(data.missingHours===0){open=data;openReason=null;}}catch(error){if(!['client-history-pending','client-history-incomplete-hour'].includes(error.code))throw error;openReason=error.code;}
 const registry=store.client(request.client);bytes+=Buffer.byteLength(JSON.stringify(registry));
 const result=rankClientProfile(current,previous,open,{instance:store.instance,request,groups,clientRecord:registry,firstSeen:(...args)=>{check();const value=store.firstSeen(...args);bytes+=Buffer.byteLength(JSON.stringify(value));if(bytes>L.readBytes)fail('client-history-read-budget');return value;},clock:()=>{check();return clock();},cancelled});
 result.recent.openHourUnavailableReason=openReason;result.readBytes=bytes;check();if(store.state().owner!==store.runId)fail('client-history-stale-writer');if(Buffer.byteLength(JSON.stringify(result))>262144)fail('client-history-output-budget');return result;
}
