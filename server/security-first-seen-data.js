import {createHash} from 'node:crypto';import {normalizeSecurityVolumeScope} from './security-volume.js';import {normalizeFirstSeenQuestion} from './security-public-suffix.js';import {regionForTerritory} from './territory-regions.js';
import {validateFirstSeenCopySummary} from './security-first-seen-copies.js';
const fail=()=>{throw Object.assign(Error('security-first-seen-invalid-input'),{code:'security-first-seen-invalid-input'});};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.split(' ').sort().join(',');
export const firstSeenHash=value=>createHash('sha256').update(value).digest('hex');
export const FIRST_SEEN_RECEIPT_TTL_MS=86400000;
export function validateFirstSeenReceipt(value,sequence){
 const bad=()=>{throw Object.assign(Error('security-first-seen-corrupt-receipt'),{code:'security-first-seen-corrupt-receipt'});},time=n=>Number.isSafeInteger(n)&&n>=0&&n<=8.64e15,key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
 if(!value||value.version!==1||value.sequence!==sequence||!Number.isSafeInteger(value.generation)||value.generation<1||!Array.isArray(value.results)||value.results.length>128||value.completeTraffic!==false||value.absence!=='unknown'||value.eligibleForAlert!==false||['firstRecorded','known','unknown'].some(k=>!Number.isSafeInteger(value[k])||value[k]<0)||value.firstRecorded+value.known+value.unknown!==value.results.length||value.receiptState!==undefined&&!['available','expired'].includes(value.receiptState))bad();
 const counts={known:0,unknown:0,'first-recorded':0};for(const r of value.results){if(!r||!key(r.namespace)||!Object.hasOwn(counts,r.state))bad();counts[r.state]++;if(r.state==='unknown'){if(typeof r.reason!=='string'||!/^[a-z-]{1,80}$/.test(r.reason)||r.value!==undefined)bad();}else if(!key(r.key)||typeof r.value!=='string'||!r.value||r.value.length>253||!(/^[a-zA-Z0-9_.-]+$/).test(r.value)||r.key!==firstSeenHash(r.namespace+'\n'+r.value)||!time(r.firstMs)||!time(r.lastMs)||r.firstMs>r.lastMs||(r.state==='known'?r.priorObservation!=='retained-record':!['unknown','expired-record'].includes(r.priorObservation)))bad();}
 if(counts.known!==value.known||counts.unknown!==value.unknown||counts['first-recorded']!==value.firstRecorded)bad();
 if(value.receiptState==='expired'&&(value.results.length||!time(value.expiredAtMs)||value.resultExpired!==true||value.copies!==undefined))bad();if(value.copies!==undefined)validateFirstSeenCopySummary(value.copies);return value;
}
export function expiredFirstSeenReceipt(value,atMs){
 return {version:1,sequence:value.sequence,generation:value.generation,firstRecorded:0,known:0,unknown:0,results:[],completeTraffic:false,absence:'unknown',eligibleForAlert:false,receiptState:'expired',resultExpired:true,expiredAtMs:atMs};
}
export function normalizeFirstSeenNamespace(input){
 if(!exact(input,'version instance scope kind includePrivate pslSha256 ruleVersion')||input.version!==1||input.ruleVersion!==1||!['fqdn','registrable-domain','country'].includes(input.kind)||typeof input.includePrivate!=='boolean')fail();
 let parsed;try{parsed=normalizeSecurityVolumeScope(input.instance,input.scope);}catch{fail();}
 const scope=parsed.kind==='segment'?{kind:parsed.kind,id:parsed.id,revision:parsed.revision}:{kind:parsed.kind,id:parsed.id};
 if(input.kind==='registrable-domain'?(typeof input.pslSha256!=='string'||!/^[a-f0-9]{64}$/.test(input.pslSha256)):(input.pslSha256!==null||input.includePrivate!==false))fail();
 const config={version:1,instance:input.instance,scope,kind:input.kind,includePrivate:input.includePrivate,pslSha256:input.pslSha256,ruleVersion:1},payload=JSON.stringify(config);if(Buffer.byteLength(payload)>1024)fail();return {config,payload,key:firstSeenHash(payload)};
}
export function normalizeFirstSeenObservation(input,instance){
 if(!exact(input,'namespace value atMs origin')||typeof input.value!=='string'||input.value.length>1024||Buffer.byteLength(input.value)>1024||!Number.isSafeInteger(input.atMs)||input.atMs<0||input.atMs>8.64e15||!['observed-query','observed-geoip','inferred','unknown'].includes(input.origin))fail();
 const ns=normalizeFirstSeenNamespace(input.namespace);if(ns.config.instance!==instance)fail();return {...ns,value:input.value,atMs:input.atMs,origin:input.origin};
}
export function classifyFirstSeenValue(row,psl){
 const {kind,includePrivate,pslSha256}=row.config;
 if(kind==='country'){const value=row.value.toUpperCase();return row.origin==='observed-geoip'&&/^[A-Z]{2}$/.test(value)&&regionForTerritory(value)?{value,reason:'observed-country'}:{value:null,reason:'unobserved-country'};}
 if(row.origin!=='observed-query')return {value:null,reason:'unobserved-question'};
 if(kind==='fqdn'){const n=normalizeFirstSeenQuestion(row.value);return {value:n.fqdn,reason:n.reason};}
 if(!psl||psl.stats().sha256!==pslSha256)return {value:null,reason:'psl-unavailable'};
 const result=psl.classifyQuestion(row.value,{includePrivate});return {value:result.value,reason:result.reason};
}
