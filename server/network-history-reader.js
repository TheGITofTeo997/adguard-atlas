import { DatabaseSync } from 'node:sqlite';
import { normalizeGeographyFilters, compileGeographyEvaluation } from '../public/geography-filters.js';
import { validateNetworkPattern, encodeNetworkPattern } from './network-history-data.js';
import { NETWORK_HOUR, networkLimits, networkFail, networkDigest, checkNetworkSchema } from './network-history-store.js';
export const NETWORK_READ_SQL=Object.freeze({
 hours:'SELECT * FROM hours WHERE hour>=? AND hour<? ORDER BY hour LIMIT 169',
 counts:'SELECT hour,pattern,hits FROM hour_counts WHERE hour>=? AND hour<? ORDER BY hour,pattern LIMIT ?',
 pattern:'SELECT octet_length(key) bytes,CASE WHEN octet_length(key)<=? THEN key END key FROM patterns WHERE id=?'
});
// A short read-only snapshot. Returned hour anchors are aggregate buckets, not
// original event timestamps. No ledger, resolver, credentials or automatic replay.
export function readNetworkHistory(file,input,{now=Date.now,clock=()=>performance.now(),limits:overrides={},cancelled=()=>false,onSnapshot=()=>{},allowCurrent=false,includeCountryCoverage=false}={}){
 const limits=networkLimits(overrides),filters=normalizeGeographyFilters(input),{fromMs,toMs,instance,segment,client,domain,excludeLocal,...predicate}=filters;
 const end=(Math.floor(now()/NETWORK_HOUR)+Number(allowCurrent))*NETWORK_HOUR;
 if(segment!==undefined||client!==undefined||domain!==undefined)networkFail('network-history-filter-unavailable');
 if(!instance||!Number.isSafeInteger(fromMs)||!Number.isSafeInteger(toMs)||fromMs%NETWORK_HOUR||toMs%NETWORK_HOUR||toMs>end||fromMs<(Math.floor(now()/NETWORK_HOUR)-168)*NETWORK_HOUR||toMs-fromMs>168*NETWORK_HOUR)networkFail('network-history-window');
 const started=clock(),check=()=>{if(cancelled())networkFail('network-history-cancelled');if(clock()-started>limits.durationMs)networkFail('network-history-time-budget');};
 if(cancelled())networkFail('network-history-cancelled');
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA query_only=ON;PRAGMA busy_timeout=0;BEGIN');
  const state=checkNetworkSchema(db,instance),from=fromMs/NETWORK_HOUR,to=toMs/NETWORK_HOUR;
  const hours=db.prepare(NETWORK_READ_SQL.hours).all(from,to);
  for(const hour of hours){
   if(![hour.pending,hour.incomplete,hour.gap].every(v=>v===0||v===1)||!Number.isSafeInteger(hour.skipped)||hour.skipped<0||hour.captured_at!==null&&(!Number.isSafeInteger(hour.captured_at)||hour.captured_at<0))networkFail('network-history-data');
   if(hour.pending)networkFail('network-history-pending-write');
   if(hour.incomplete)networkFail('network-history-incomplete');
  }
  onSnapshot(db);check();
  const candidates=new Map();let references=0;
  for(const row of db.prepare(NETWORK_READ_SQL.counts).iterate(from,to,limits.readReferences+1)){
   if(++references>limits.readReferences||!Number.isSafeInteger(row.hits)||row.hits<1)networkFail('network-history-reference-budget');
   if(!candidates.has(row.pattern)){
    if(candidates.size>=limits.readPatterns)networkFail('network-history-pattern-budget');
    candidates.set(row.pattern,{count:0,hours:[]});
   }
   const item=candidates.get(row.pattern);item.count+=row.hits;if(!Number.isSafeInteger(item.count))networkFail('network-history-count-budget');
   item.hours.push({bucketStartMs:row.hour*NETWORK_HOUR,count:row.hits});if(references%32===0)check();
  }
  const evaluate=compileGeographyEvaluation(predicate),destinationFilter=['country','asn','provider'].some(k=>Object.hasOwn(predicate,k));
  const uncertain=new Set(hours.filter(h=>h.gap).map(h=>h.hour));
  if(state.uncertain_from!==null)for(let hour=Math.max(from,state.uncertain_from);hour<Math.min(to,state.uncertain_to+1);hour++)uncertain.add(hour);
  const result={aggregation:'hourly-network-pattern',projectionScope:'network',coverage:uncertain.size?'gapped':'partial',
   upstreamComplete:false,currentHourExcluded:!allowCurrent,fromMs,toMs,observingSince:state.observing_since,
   captureUncertaintyHours:uncertain.size,hourSnapshots:hours.map(h=>({bucketStartMs:h.hour*NETWORK_HOUR,capturedAt:h.captured_at,uncertain:uncertain.has(h.hour),skipped:h.skipped})),skippedQueries:hours.reduce((sum,h)=>sum+h.skipped,0),
   scannedPatterns:candidates.size,scannedReferences:references,matchedQueries:0,unknownFilterQueries:0,rows:[]};
  if(!Number.isSafeInteger(result.skippedQueries))networkFail('network-history-count-budget');
  const unknownBuckets=includeCountryCoverage?new Map():null;
  const get=db.prepare(NETWORK_READ_SQL.pattern);let bytes=0;
  for(const [id,item]of candidates){
   check();const row=get.get(limits.payloadBytes,id);
   if(!row||row.bytes>limits.payloadBytes||row.key===null||networkDigest(row.key)!==id)networkFail('network-history-data');
   bytes+=row.bytes;if(bytes>limits.readBytes)networkFail('network-history-byte-budget');
   const pattern=validateNetworkPattern(JSON.parse(row.key));
   if(pattern.instance!==instance||encodeNetworkPattern(pattern)!==row.key)networkFail('network-history-data');
   if(excludeLocal&&pattern.localDomain)continue;
   const evaluation=evaluate(pattern);
   if(evaluation.state==='unknown'){if(unknownBuckets)for(const h of item.hours)unknownBuckets.set(h.bucketStartMs,(unknownBuckets.get(h.bucketStartMs)??0)+h.count);result.unknownFilterQueries+=item.count;if(!Number.isSafeInteger(result.unknownFilterQueries))networkFail('network-history-count-budget');continue;}
   if(evaluation.state==='budget-exceeded')networkFail('network-history-pattern-budget');
   if(evaluation.state!=='match')continue;
   result.matchedQueries+=item.count;if(!Number.isSafeInteger(result.matchedQueries))networkFail('network-history-count-budget');
   result.rows.push({...item,query:{...pattern,destinations:destinationFilter?evaluation.matchingDestinationIndexes.map(i=>pattern.destinations[i]):pattern.destinations}});
  }
  if(includeCountryCoverage){result.uncertainHours=[...uncertain].sort((a,b)=>a-b);result.unknownFilterBuckets=[...unknownBuckets].sort((a,b)=>a[0]-b[0]).map(([bucketStartMs,count])=>({bucketStartMs,count}));}
  const outputBytes=Buffer.byteLength(JSON.stringify(result));check();if(outputBytes>limits.outputBytes)networkFail('network-history-output-budget');
  return result;
 }finally{if(db.isTransaction)db.exec('ROLLBACK');db.close();}
}
