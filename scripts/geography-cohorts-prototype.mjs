import { isIP } from 'node:net';
import { isPublicAddress } from '../server/ip-address.js';
import { regionForTerritory } from '../server/territory-regions.js';
import { normalizeGeographyFilters, compileGeographyEvaluation } from '../public/geography-filters.js';
const HOUR=3_600_000;
export const COHORT_LIMITS=Object.freeze({patterns:8192,bytes:8*1024**2,patternBytes:16384,pending:2000,references:65536,readReferences:65536,readPatterns:2048,readBytes:2*1024**2,outputBytes:2*1024**2});
const text=(value,max,optional=false)=>{
 if(optional&&(value===undefined||value===null||value===''))return null;
 if(typeof value!=='string'||!value||value.length>max||/[\u0000-\u001f\u007f]/.test(value))throw TypeError('Invalid cohort text');
 return value;
};
// Allowlisted event projection. No IDs, timestamps, upstreams or credentials in
// the key. Full destination tuples keep conjunctions on the same observed IP.
export function canonicalGeographyCohort(input,{scope='full'}={}){
 if(!['full','network'].includes(scope))throw TypeError('Invalid cohort scope');
 if(!input||!Array.isArray(input.destinations)||input.destinations.length>64||typeof input.filtered!=='boolean')throw TypeError('Invalid cohort query');
 const query={instance:text(input.instance,128),client:text(input.client,128),domain:text(input.domain,253).toLowerCase().replace(/\.$/,''),
  recordType:text(input.recordType,20).toUpperCase(),status:text(input.status,20).toUpperCase(),filtered:input.filtered,privateAnswers:0,inferredAnswers:0,destinations:[]};
 if(!query.domain||!/^[A-Z0-9_]{1,20}$/.test(query.recordType)||!/^[A-Z0-9_]{1,20}$/.test(query.status))throw TypeError('Invalid cohort DNS fields');
 query.localDomain=/\.(local|lan|home|arpa|internal|localdomain)\.?$/i.test(query.domain);
 if(scope==='network'){query.client=null;query.domain=null;}
 const destinations=new Map(),seen=new Set();
 for(const destination of input.destinations){
  if(!destination||!['observed','inferred'].includes(destination.provenance))throw TypeError('Invalid cohort provenance');
  const ip=text(destination.ip,64),id=destination.provenance+':'+ip;
  if(!isIP(ip))throw TypeError('Invalid cohort IP');
  if(seen.has(id))throw TypeError('Duplicate cohort address');seen.add(id);
  if(destination.provenance==='inferred'){query.inferredAnswers++;continue;}
  if(!isPublicAddress(ip)){query.privateAnswers++;continue;}
  const geoSource=text(destination.geoSource,128,true),asnSource=text(destination.asnSource,128,true);
  const d={ip,provenance:'observed',countryCode:geoSource?.trim()&&regionForTerritory(destination.countryCode)?destination.countryCode.toUpperCase():null,
   geoSource,geoVersion:text(destination.geoVersion,128,true),
   asn:Number.isInteger(destination.asn)&&destination.asn>0&&destination.asn<=4294967295?destination.asn:null,
   organization:text(destination.organization,128,true),asnSource,asnVersion:text(destination.asnVersion,128,true),
   lat:null,lng:null};
  if(Number.isFinite(destination.lat)&&Number.isFinite(destination.lng)&&Math.abs(destination.lat)<=90&&Math.abs(destination.lng)<=180){d.lat=destination.lat;d.lng=destination.lng;}
  if(scope==='network')delete d.ip;
  destinations.set(JSON.stringify(d),d);
 }
 query.destinations=[...destinations].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,value])=>value);
 return query;
}
// Experimental, unwired reducer. Inputs must follow successful raw/enrichment
// commits. A durable projection needs an explicit crash/flush protocol first.
export class GeographyCohorts{
 constructor({instance,now=Date.now,limits=COHORT_LIMITS,scope='full'}){
  if(!['full','network'].includes(scope))throw TypeError('Invalid cohort scope');
  text(instance,128);
  for(const key of Object.keys(COHORT_LIMITS))if(!Number.isSafeInteger(limits[key])||limits[key]<1||limits[key]>COHORT_LIMITS[key])throw TypeError('Invalid cohort limits');
  Object.assign(this,{instance,now,limits,scope});this.started=now();this.pending=new Set();this.buckets=new Map();this.dictionary=new Map();this.references=0;
  this.bytes=0;this.patterns=0;this.skipped=0;this.admissionLoss=false;
 }
 admit(entries){
  for(const {id,mode}of entries){
   if(mode!=='live')continue;
   if(!Number.isSafeInteger(id)||id<1)throw TypeError('Invalid cohort admission');
   if(this.pending.size>=this.limits.pending&&!this.pending.has(id)){this.skipped++;this.admissionLoss=true;continue;}
   this.pending.add(id);
  }
 }
 discardPending(){this.skipped+=this.pending.size;this.pending.clear();this.admissionLoss=true;}
 expire(){
  const cutoff=Math.floor(this.now()/HOUR)-168;
  for(const [hour,bucket]of this.buckets)if(hour<cutoff){
   for(const key of bucket.patterns.keys()){
    const entry=this.dictionary.get(key);entry.refs--;this.references--;
    if(!entry.refs){this.bytes-=entry.bytes;this.dictionary.delete(key);this.patterns--;}
   }this.buckets.delete(hour);
  }
 }
 record(events){
  this.expire();
  for(const {id,timestampMs,query:input}of events){
   if(!this.pending.delete(id))continue;
   const now=this.now(),current=Math.floor(now/HOUR);
   if(!Number.isSafeInteger(timestampMs)||timestampMs<this.started||timestampMs>now+2000||Math.floor(timestampMs/HOUR)<current-168){this.skipped++;this.admissionLoss=true;continue;}
   const hour=Math.floor(timestampMs/HOUR);
   if(!this.buckets.has(hour))this.buckets.set(hour,{patterns:new Map(),incomplete:false,skipped:0});
   const bucket=this.buckets.get(hour);
   const refuse=()=>{bucket.incomplete=true;bucket.skipped++;this.skipped++;};
   if(bucket.incomplete){refuse();continue;}
   try{
    const query=canonicalGeographyCohort(input,{scope:this.scope});
    if(query.instance!==this.instance)throw TypeError('Instance mismatch');
    const key=JSON.stringify(query),bytes=Buffer.byteLength(key);
    if(bytes>this.limits.patternBytes)throw Error('Cohort pattern budget');
    const saved=bucket.patterns.get(key);
    if(saved){if(saved.count===Number.MAX_SAFE_INTEGER)throw Error('Cohort count budget');saved.count++;continue;}
    let entry=this.dictionary.get(key);
    if(this.references>=this.limits.references||!entry&&(this.patterns>=this.limits.patterns||this.bytes+bytes>this.limits.bytes))throw Error('Cohort storage budget');
    if(!entry){entry={key,query,bytes,refs:0};this.dictionary.set(key,entry);this.bytes+=bytes;this.patterns++;}
    entry.refs++;this.references++;bucket.patterns.set(entry.key,{count:1});
   }catch{refuse();}
  }
 }
 select(input){
  this.expire();const filters=normalizeGeographyFilters(input),{fromMs,toMs,segment,...predicate}=filters;
  const closed=Math.floor(this.now()/HOUR)*HOUR;
  if(segment!==undefined)return {error:'cohort-segment-unavailable'};
  if(this.scope==='network'&&['client','domain'].some(key=>Object.hasOwn(predicate,key)))return {error:'cohort-filter-unavailable'};
  const excludeLocal=predicate.excludeLocal===true;
  if(this.scope==='network')delete predicate.excludeLocal;
  if(!Number.isSafeInteger(fromMs)||!Number.isSafeInteger(toMs)||fromMs%HOUR||toMs%HOUR||toMs>closed||toMs-fromMs>168*HOUR)return {error:'cohort-window-unsupported'};
  if(predicate.instance!==undefined&&predicate.instance!==this.instance)return {error:'cohort-instance-unavailable'};
  const selected=[...this.buckets].filter(([hour])=>hour*HOUR>=fromMs&&hour*HOUR<toMs);
  if(selected.some(([,bucket])=>bucket.incomplete))return {error:'cohort-incomplete'};
  const candidates=new Map();let references=0,bytes=0;
  for(const [hour,bucket]of selected)for(const [key,{count}]of bucket.patterns){
   if(++references>this.limits.readReferences)return {error:'cohort-read-budget'};
   if(!candidates.has(key)){
    const entry=this.dictionary.get(key);bytes+=entry.bytes;
    if(candidates.size>=this.limits.readPatterns||bytes>this.limits.readBytes)return {error:'cohort-read-budget'};
    candidates.set(key,{query:entry.query,count:0,hours:[]});
   }
   const candidate=candidates.get(key);candidate.count+=count;if(!Number.isSafeInteger(candidate.count))return {error:'cohort-count-budget'};candidate.hours.push({bucketStartMs:hour*HOUR,count});
  }
  const evaluate=compileGeographyEvaluation(predicate),destinationFilter=['country','asn','provider'].some(key=>Object.hasOwn(predicate,key));
  const result={projectionScope:this.scope,aggregation:'hourly-query-pattern',coverage:this.admissionLoss?'gapped':'partial',upstreamComplete:false,observingSince:this.started,
   admissionLossSinceStart:this.admissionLoss,fromMs,toMs,scannedPatterns:candidates.size,scannedReferences:references,matchedQueries:0,unknownFilterQueries:0,rows:[]};
  for(const {query,count,hours}of candidates.values()){
   if(this.scope==='network'&&excludeLocal&&query.localDomain)continue;
   const evaluation=evaluate(query);
   if(evaluation.state==='unknown'){result.unknownFilterQueries+=count;continue;}
   if(evaluation.state==='budget-exceeded')return {error:'cohort-read-budget'};
   if(evaluation.state!=='match')continue;
   result.matchedQueries+=count;if(!Number.isSafeInteger(result.matchedQueries))return {error:'cohort-count-budget'};
   result.rows.push({hours,count,query:{...query,destinations:(destinationFilter?
    evaluation.matchingDestinationIndexes.map(i=>query.destinations[i]):query.destinations).map(d=>({...d}))}});
  }
  if(Buffer.byteLength(JSON.stringify(result))>this.limits.outputBytes)return {error:'cohort-output-budget'};
  return result;
 }
}
