import { readNetworkHistory } from './network-history-reader.js';
import { NETWORK_HOUR as H,networkFail } from './network-history-store.js';
import { regionForTerritory } from '../public/territory-regions.js';
const add=(object,key,value)=>{object[key]+=value;if(!Number.isSafeInteger(object[key]))networkFail('network-history-count-budget');};
export function summarizeNetworkCountries(history,{fromMs,toMs,previousSupported=true,cancelled=()=>false,clock=()=>performance.now()}={}){
 const started=clock(),check=()=>{if(cancelled())networkFail('network-history-cancelled');if(clock()-started>50)networkFail('network-history-time-budget');};check();
 if(!history||!Array.isArray(history.rows)||history.rows.length>2048)networkFail('network-history-pattern-budget');
 const size=toMs-fromMs,previousFrom=fromMs-size;
 const periods=[previousSupported?period(previousFrom,fromMs):null,period(fromMs,toMs)],maps=[new Map(),new Map()],sources=new Set(),versions=new Set();let evidenceTruncated=false;
 function period(from,to){return {fromMs:from,toMs:to,matchedQueries:0,blockedQueries:0,eligibleQueries:0,locatedQueries:0,unlocatedQueries:0,partialLocationQueries:0,
  countryHits:0,distinctCountries:0,unknownRate:null,localDomainQueries:0,unknownGeoVersionQueries:0,privateAnswerQueries:0,inferredAnswerQueries:0,nxdomainQueries:0,unknownFilterQueries:0,skippedQueries:0,recordedHours:0,captureUncertaintyHours:0,coverage:'partial'};}
 const evidence=(set,value)=>{if(typeof value!=='string'||!value.trim())return;if(set.size>=32&&!set.has(value)){evidenceTruncated=true;return;}set.add(value);};
 for(const row of history.rows){
  check();const query=row.query,weights=[0,0];
  for(const bucket of row.hours){const i=bucket.bucketStartMs>=fromMs?1:0;weights[i]+=bucket.count;if(!Number.isSafeInteger(weights[i]))networkFail('network-history-count-budget');}
  for(const [i,p]of periods.entries()){
   const weight=weights[i];if(!p||!weight)continue;
   add(p,'matchedQueries',weight);if(query.localDomain)add(p,'localDomainQueries',weight);if(query.privateAnswers>0)add(p,'privateAnswerQueries',weight);if(query.inferredAnswers>0)add(p,'inferredAnswerQueries',weight);
   if(query.status==='NXDOMAIN')add(p,'nxdomainQueries',weight);
   if(query.filtered){add(p,'blockedQueries',weight);continue;}
   add(p,'eligibleQueries',weight);const countries=new Set();let unknownVersion=false,unknown=query.privateAnswers>0||query.inferredAnswers>0||!query.destinations.length;
   for(const d of query.destinations){
    if(d.provenance!=='observed'||typeof d.geoSource!=='string'||!d.geoSource.trim()||!regionForTerritory(d.countryCode)){unknown=true;continue;}
    countries.add(d.countryCode);if(typeof d.geoVersion!=='string'||!d.geoVersion.trim())unknownVersion=true;evidence(sources,d.geoSource);evidence(versions,d.geoVersion);
   }
   if(unknownVersion)add(p,'unknownGeoVersionQueries',weight);
   if(countries.size)add(p,'locatedQueries',weight);else add(p,'unlocatedQueries',weight);
   if(countries.size&&unknown)add(p,'partialLocationQueries',weight);
   for(const code of countries){maps[i].set(code,(maps[i].get(code)??0)+weight);add(p,'countryHits',weight);}
  }
 }
 for(const [i,p]of periods.entries())if(p){
  p.distinctCountries=maps[i].size;p.unknownRate=p.eligibleQueries?p.unlocatedQueries/p.eligibleQueries:null;
  const snapshots=history.hourSnapshots.filter(h=>h.bucketStartMs>=p.fromMs&&h.bucketStartMs<p.toMs);p.recordedHours=snapshots.length;
  for(const snapshot of snapshots)add(p,'skippedQueries',snapshot.skipped??0);
  p.captureUncertaintyHours=history.uncertainHours.filter(h=>h*H>=p.fromMs&&h*H<p.toMs).length;p.coverage=p.captureUncertaintyHours?'gapped':'partial';
  for(const h of history.unknownFilterBuckets)if(h.bucketStartMs>=p.fromMs&&h.bucketStartMs<p.toMs)add(p,'unknownFilterQueries',h.count);
 }
 const current=periods[1],previous=periods[0]?.recordedHours?periods[0]:null;
 const rows=[...maps[1]].sort((a,b)=>b[1]-a[1]||(a[0]<b[0]?-1:a[0]>b[0]?1:0)).slice(0,20).map(([code,currentHits])=>{
  const previousHits=previous?(maps[0].get(code)??0):null;
  return {code,currentHits,currentShare:current.countryHits?currentHits/current.countryHits:null,previousHits,
   previousShare:previous?.countryHits?previousHits/previous.countryHits:null,deltaHits:previous?currentHits-previousHits:null};
 });
 const result={unit:'observed-country-hit',aggregation:'hourly-network-pattern',projectionScope:'network',upstreamComplete:false,currentHourExcluded:true,
  current,previous,previousUnavailableReason:previous?null:previousSupported?'no-captured-hours':'outside-network-retention',
  observingSince:history.observingSince,scannedPatterns:history.scannedPatterns,scannedReferences:history.scannedReferences,
  geoSources:[...sources].sort(),geoVersions:[...versions].sort(),evidenceTruncated,pendingQueries:null,rows};
 if(Buffer.byteLength(JSON.stringify(result))>128*1024)networkFail('network-history-output-budget');check();return result;
}
export function readNetworkCountries(file,filters,options={}){
 const size=filters.toMs-filters.fromMs,now=(options.now??Date.now)();
 const previousSupported=filters.fromMs-size>=(Math.floor(now/H)-168)*H;
 const history=readNetworkHistory(file,{...filters,fromMs:previousSupported?filters.fromMs-size:filters.fromMs},{...options,includeCountryCoverage:true});
 return summarizeNetworkCountries(history,{fromMs:filters.fromMs,toMs:filters.toMs,previousSupported,cancelled:options.cancelled});
}
