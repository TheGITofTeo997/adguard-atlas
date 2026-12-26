import {createHash} from 'node:crypto';
import {domainToASCII} from 'node:url';
import {normalizeClientInstance, observedClientIdentity} from './client-identity.js';
import {normalizeSegmentAssignment} from '../public/network-segment-live.js';
import {normalizeVolumeRule, normalizeSecurityVolumeBucket} from './security-volume.js';
import {addSegmentReceipt, normalizeSegmentReceipts, segmentReceiptCount, hasSegmentReceipt} from './segment-history-receipts.js';

export const SECURITY_AGGREGATION_LIMITS=Object.freeze({clients:128,segments:64,events:65536,batch:32,checkpointBytes:262144,sketchRegisters:256});
const L=SECURITY_AGGREGATION_LIMITS;
export const SECURITY_RECORD_TYPES=Object.freeze(['A','AAAA','CNAME','TXT','HTTPS','SVCB','MX','NS','SOA','PTR','SRV','CAA','DS','DNSKEY','NAPTR','TLSA','OTHER','UNKNOWN']);
const TYPES=SECURITY_RECORD_TYPES;
const RCODES=new Set(['NOERROR','FORMERR','SERVFAIL','NXDOMAIN','NOTIMP','REFUSED','YXDOMAIN','YXRRSET','NXRRSET','NOTAUTH','NOTZONE']);
const fail=code=>{throw Object.assign(Error(code),{code});};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const count=n=>Number.isSafeInteger(n)&&n>=0;
const key=s=>JSON.stringify([s.kind,s.id,s.revision??null]);
function dns(value){if(value===null)return null;if(typeof value!=='string'||value.length>253||/[\s\p{Cc}\p{Cf}]/u.test(value))fail('security-aggregation-invalid-domain');if(value==='.')return value;const name=domainToASCII(value.toLowerCase().replace(/\.$/,'')).toLowerCase();if(!name||name.length>253||!/^[a-z0-9_*.-]+$/.test(name)||name.split('.').some(s=>!s||s.length>63))fail('security-aggregation-invalid-domain');return name;}
const label=v=>{if(v===null)return null;if(typeof v!=='string'||!/^[A-Z0-9_]{1,20}$/.test(v))fail('security-aggregation-invalid-dns-field');return v;};
const row=scope=>({scope,queries:0,blockedObserved:0,unknownFiltering:0,nxdomainObserved:0,unknownStatus:0,unknownDomains:0,types:Array(TYPES.length).fill(0),registers:new Uint8Array(256)});
function domainMeasure(r){
 let occupied=0,sum=0;for(const rank of r.registers){if(rank)occupied++;sum+=2**(-rank);}
 const m=256,raw=(0.7213/(1+1.079/m))*m*m/sum,estimate=raw<=2.5*m&&occupied<m?-m*Math.log1p(-occupied/m):raw,saturated=!Number.isFinite(estimate)||estimate>Number.MAX_SAFE_INTEGER;
 return {method:'sha256-hll-256',state:saturated?'saturated':r.unknownDomains?'partial-estimate':'estimate',estimate:saturated?null:Math.min(r.queries-r.unknownDomains,Math.round(estimate)),relativeStandardError:1.04/Math.sqrt(m),lowerBound:occupied,unknownQueries:r.unknownDomains,occupiedRegisters:occupied};
}

// Isolated single-bucket incremental reducer. A future worker owns at most two buckets.
// No IO, raw scans, discovery, timers, side effects or automatic coverage certification.
export class SecurityAggregationBucket{
 constructor({instance,fromMs,bucketMinutes=5,mode='live'}){
  normalizeClientInstance(instance);const r=normalizeVolumeRule({bucketMinutes});
  normalizeSecurityVolumeBucket({instance,scope:{kind:'instance',id:instance},fromMs,toMs:fromMs+bucketMinutes*60000,queries:0,blocked:0,nxdomain:0,coverage:'unknown',collector:'degraded',acquisition:mode,closed:false},r);
  Object.assign(this,{instance,fromMs,toMs:fromMs+bucketMinutes*60000,bucketMinutes,mode});
  this.rows=new Map([[key({kind:'instance',id:instance}),row({kind:'instance',id:instance})]]);this.receipts=[];this.clients=0;this.segments=0;this.unassociableSources=0;this.unavailableSegments=0;this.incomplete=false;
 }
 record(events){
  if(!Array.isArray(events)||events.length>L.batch){this.incomplete=true;fail('security-aggregation-batch-budget');}
  if(this.incomplete)fail('security-aggregation-incomplete');let accepted=0,duplicates=0,ignored=0;
  try{for(const e of events){
   if(!exact(e,['id','timestampMs','mode','client','assignment','domain','recordType','status','filteringKnown','filtered'])||!Number.isSafeInteger(e.id)||e.id<1||!Number.isSafeInteger(e.timestampMs)||!['live','backfill'].includes(e.mode))fail('security-aggregation-invalid-event');
   if(e.mode!==this.mode){ignored++;continue;}
   if(e.timestampMs<this.fromMs||e.timestampMs>=this.toMs)fail('security-aggregation-event-range');
   if(hasSegmentReceipt(this.receipts,e.id)){duplicates++;continue;} // IDs must be immutable projection admission tickets.
   if(segmentReceiptCount(this.receipts)>=L.events)fail('security-aggregation-event-budget');
   let receipts;try{receipts=addSegmentReceipt(this.receipts,e.id).ranges;}catch{fail('security-aggregation-receipt-budget');}
   if(e.client!==null&&(typeof e.client!=='string'||e.client.length>128))fail('security-aggregation-invalid-client');
   let client=null;try{client=observedClientIdentity(this.instance,e.client).address;}catch{ /* Unsupported identities remain instance-only, never persisted. */ }
   let assignment;try{assignment=e.assignment===null?null:normalizeSegmentAssignment(e.assignment);}catch{fail('security-aggregation-invalid-assignment');}
   if(assignment?.status==='assigned'&&!client)fail('security-aggregation-invalid-assignment');
   const segment=client&&assignment&&['configured-cidr','no-matching-cidr'].includes(assignment.reason)?{kind:'segment',id:assignment.segmentId??'unassigned',revision:assignment.revision}:null;
   const scopes=[{kind:'instance',id:this.instance},...(client?[{kind:'client',id:client}]:[]),...(segment?[segment]:[])];
   const nextClients=this.clients+scopes.filter(s=>s.kind==='client'&&!this.rows.has(key(s))).length,nextSegments=this.segments+scopes.filter(s=>s.kind==='segment'&&!this.rows.has(key(s))).length;
   if(nextClients>L.clients||nextSegments>L.segments)fail('security-aggregation-scope-budget');
   if(![true,false,null].includes(e.filteringKnown)||e.filtered!==null&&typeof e.filtered!=='boolean'||e.filteringKnown===true&&typeof e.filtered!=='boolean')fail('security-aggregation-invalid-filtering');
   const domain=dns(e.domain),type=label(e.recordType),status=label(e.status),index=type===null?TYPES.indexOf('UNKNOWN'):Math.max(0,TYPES.indexOf(TYPES.includes(type)?type:'OTHER'));
   let position=null,rank=0;if(domain!==null){const digest=createHash('sha256').update(domain).digest();position=digest[0];rank=1;for(let i=1;i<8;i++){if(digest[i]===0){rank+=8;continue;}rank+=Math.clz32(digest[i])-24;break;}}
   const changes=scopes.map(scope=>{const old=this.rows.get(key(scope))??row(scope),n={...old,types:[...old.types],registers:old.registers.slice()};n.queries++;n.types[index]++;if(e.filteringKnown!==true)n.unknownFiltering++;else if(e.filtered)n.blockedObserved++;if(!RCODES.has(status))n.unknownStatus++;else if(status==='NXDOMAIN')n.nxdomainObserved++;if(domain===null)n.unknownDomains++;else n.registers[position]=Math.max(n.registers[position],rank);return n;});
   for(const n of changes)this.rows.set(key(n.scope),n);this.receipts=receipts;this.clients=nextClients;this.segments=nextSegments;if(!client)this.unassociableSources++;if(!segment)this.unavailableSegments++;accepted++;
  }}catch(error){this.incomplete=true;throw error;}
  return {accepted,duplicates,ignored};
 }
 markIncomplete(){this.incomplete=true;}
 buckets({coverage='unknown',collector='degraded',closed=false}={}){
  if(this.incomplete)fail('security-aggregation-incomplete');
  return [...this.rows.values()].map(r=>({bucket:normalizeSecurityVolumeBucket({instance:this.instance,scope:r.scope,fromMs:this.fromMs,toMs:this.toMs,queries:r.queries,blocked:r.unknownFiltering?null:r.blockedObserved,nxdomain:r.unknownStatus?null:r.nxdomainObserved,coverage,collector,acquisition:this.mode,closed},{bucketMinutes:this.bucketMinutes}),
   evidence:{blockedObserved:r.blockedObserved,unknownFiltering:r.unknownFiltering,nxdomainObserved:r.nxdomainObserved,unknownStatus:r.unknownStatus,recordTypes:Object.fromEntries(TYPES.map((t,i)=>[t,r.types[i]])),distinctDomains:domainMeasure(r),newDestinations:{state:'unavailable',queries:null,reason:'scoped-first-seen-not-supplied'}}}));
 }
 checkpoint(){
  const result={version:1,instance:this.instance,fromMs:this.fromMs,bucketMinutes:this.bucketMinutes,mode:this.mode,incomplete:this.incomplete,unassociableSources:this.unassociableSources,unavailableSegments:this.unavailableSegments,
   receipts:this.receipts.map(p=>[...p]),rows:[...this.rows.values()].map(r=>({...r,scope:{...r.scope},types:[...r.types],registers:Buffer.from(r.registers).toString('hex')}))};
  if(Buffer.byteLength(JSON.stringify(result))>L.checkpointBytes){this.incomplete=true;fail('security-aggregation-checkpoint-budget');}return result;
 }
 static restore(value){
  if(!exact(value,['version','instance','fromMs','bucketMinutes','mode','incomplete','unassociableSources','unavailableSegments','receipts','rows'])||value.version!==1||typeof value.incomplete!=='boolean'||!count(value.unassociableSources)||!count(value.unavailableSegments)||!Array.isArray(value.rows)||value.rows.length>1+L.clients+L.segments)fail('security-aggregation-invalid-checkpoint');
  const b=new SecurityAggregationBucket(value);let receipts;try{receipts=normalizeSegmentReceipts(value.receipts);}catch{fail('security-aggregation-invalid-checkpoint');}if(segmentReceiptCount(receipts)>L.events)fail('security-aggregation-invalid-checkpoint');b.rows.clear();let clientQueries=0,segmentQueries=0;
  for(const raw of value.rows){
   if(!exact(raw,['scope','queries','blockedObserved','unknownFiltering','nxdomainObserved','unknownStatus','unknownDomains','types','registers'])||!['queries','blockedObserved','unknownFiltering','nxdomainObserved','unknownStatus','unknownDomains'].every(k=>count(raw[k]))||raw.queries>L.events||raw.blockedObserved+raw.unknownFiltering>raw.queries||raw.nxdomainObserved+raw.unknownStatus>raw.queries||raw.unknownDomains>raw.queries||!Array.isArray(raw.types)||raw.types.length!==TYPES.length||!raw.types.every(count)||raw.types.reduce((a,n)=>a+n,0)!==raw.queries||typeof raw.registers!=='string'||!/^[a-f0-9]{512}$/.test(raw.registers))fail('security-aggregation-invalid-checkpoint');
   normalizeSecurityVolumeBucket({instance:b.instance,scope:raw.scope,fromMs:b.fromMs,toMs:b.toMs,queries:raw.queries,blocked:null,nxdomain:null,coverage:'unknown',collector:'degraded',acquisition:b.mode,closed:false},{bucketMinutes:b.bucketMinutes});
   if(raw.scope.kind!=='instance'&&!raw.queries)fail('security-aggregation-invalid-checkpoint');
   if(b.rows.has(key(raw.scope)))fail('security-aggregation-invalid-checkpoint');
   const restored={...raw,scope:{...raw.scope},types:[...raw.types],registers:new Uint8Array(Buffer.from(raw.registers,'hex'))};if(restored.registers.some(n=>n>57)||domainMeasure(restored).occupiedRegisters>raw.queries-raw.unknownDomains)fail('security-aggregation-invalid-checkpoint');
   b.rows.set(key(raw.scope),restored);if(raw.scope.kind==='client'){b.clients++;clientQueries+=raw.queries;}else if(raw.scope.kind==='segment'){b.segments++;segmentQueries+=raw.queries;}
  }
  const total=b.rows.get(key({kind:'instance',id:b.instance}))?.queries;if(total!==segmentReceiptCount(receipts)||clientQueries+value.unassociableSources!==total||segmentQueries+value.unavailableSegments!==total||b.clients>L.clients||b.segments>L.segments)fail('security-aggregation-invalid-checkpoint');
  const instance=b.rows.get(key({kind:'instance',id:b.instance}));
  for(const [kind,unattributed]of [['client',value.unassociableSources],['segment',value.unavailableSegments]]){
   const parts=[...b.rows.values()].filter(r=>r.scope.kind===kind);
   for(const field of ['blockedObserved','unknownFiltering','nxdomainObserved','unknownStatus','unknownDomains']){const sum=parts.reduce((n,r)=>n+r[field],0);if(sum>instance[field]||instance[field]-sum>unattributed)fail('security-aggregation-invalid-checkpoint');}
   for(let i=0;i<TYPES.length;i++)if(parts.reduce((n,r)=>n+r.types[i],0)>instance.types[i])fail('security-aggregation-invalid-checkpoint');
   for(let i=0;i<256;i++){const combined=parts.reduce((n,r)=>Math.max(n,r.registers[i]),0);if(combined>instance.registers[i]||!unattributed&&combined!==instance.registers[i])fail('security-aggregation-invalid-checkpoint');}
  }
  if(Buffer.byteLength(JSON.stringify(value))>L.checkpointBytes)fail('security-aggregation-invalid-checkpoint');
  Object.assign(b,{receipts,incomplete:value.incomplete,unassociableSources:value.unassociableSources,unavailableSegments:value.unavailableSegments});return b;
 }
}
