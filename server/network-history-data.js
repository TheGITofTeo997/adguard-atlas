import { isIP } from 'node:net';
import { isPublicAddress } from './ip-address.js';
import { regionForTerritory } from './territory-regions.js';
const optional=(v,max=128)=>{
 if(v===undefined||v===null||v==='')return null;
 if(typeof v!=='string'||v.length>max||/[\u0000-\u001f\u007f]/.test(v))throw TypeError('Invalid network evidence');
 return v;
};
const required=(v,max)=>{const s=optional(v,max);if(!s)throw TypeError('Missing network field');return s;};
const keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===expected.length&&expected.every(k=>Object.hasOwn(value,k));
const fields=['instance','client','domain','recordType','status','filtered','privateAnswers','inferredAnswers','destinations','localDomain'];
const destinationFields=['provenance','countryCode','geoSource','geoVersion','asn','organization','asnSource','asnVersion','lat','lng'];
export function validateNetworkPattern(p){
 if(!keys(p,fields)||p.client!==null||p.domain!==null||typeof p.filtered!=='boolean'||typeof p.localDomain!=='boolean')throw TypeError('Invalid network pattern');
 required(p.instance,128);
 for(const key of ['recordType','status'])if(!/^[A-Z0-9_]{1,20}$/.test(required(p[key],20)))throw TypeError('Invalid network DNS field');
 for(const key of ['privateAnswers','inferredAnswers'])if(!Number.isInteger(p[key])||p[key]<0||p[key]>64)throw TypeError('Invalid answer coverage');
 if(!Array.isArray(p.destinations)||p.destinations.length+p.privateAnswers+p.inferredAnswers>64)throw TypeError('Network answer budget');
 let previous=null;
 for(const d of p.destinations){
  if(!keys(d,destinationFields)||d.provenance!=='observed')throw TypeError('Invalid network destination');
  for(const key of ['geoSource','geoVersion','organization','asnSource','asnVersion'])if(d[key]!==null)required(d[key],128);
  if(d.countryCode!==null&&(!regionForTerritory(d.countryCode)||d.countryCode!==d.countryCode.toUpperCase()||!d.geoSource?.trim()))throw TypeError('Invalid network territory');
  if(d.asn!==null&&(!Number.isInteger(d.asn)||d.asn<1||d.asn>4294967295))throw TypeError('Invalid network ASN');
  if(d.lat!==null||d.lng!==null)if(!Number.isFinite(d.lat)||!Number.isFinite(d.lng)||Math.abs(d.lat)>90||Math.abs(d.lng)>180)throw TypeError('Invalid network coordinates');
  const current=JSON.stringify(Object.fromEntries(destinationFields.map(k=>[k,d[k]])));if(previous!==null&&current<=previous)throw TypeError('Noncanonical network destinations');previous=current;
 }
 return p;
}
export function canonicalNetworkQuery(input){
 if(!input||typeof input.filtered!=='boolean'||!Array.isArray(input.destinations)||input.destinations.length>64)throw TypeError('Invalid network query');
 const domain=required(input.domain,253).toLowerCase().replace(/\.$/,'');required(input.client,128);
 if(!domain)throw TypeError('Invalid domain');
 const result={instance:required(input.instance,128),client:null,domain:null,
  recordType:required(input.recordType,20).toUpperCase(),status:required(input.status,20).toUpperCase(),filtered:input.filtered,
  privateAnswers:0,inferredAnswers:0,destinations:[],localDomain:/\.(local|lan|home|arpa|internal|localdomain)\.?$/i.test(domain)};
 const tuples=new Map(),addresses=new Set();
 for(const d of input.destinations){
  if(!d||!['observed','inferred'].includes(d.provenance)||!isIP(d.ip))throw TypeError('Invalid observed address');
  const token=d.provenance+':'+d.ip;if(addresses.has(token))throw TypeError('Duplicate address');addresses.add(token);
  if(d.provenance==='inferred'){result.inferredAnswers++;continue;}
  if(!isPublicAddress(d.ip)){result.privateAnswers++;continue;}
  const geoSource=optional(d.geoSource);
  const tuple={provenance:'observed',countryCode:geoSource?.trim()&&regionForTerritory(d.countryCode)?d.countryCode.toUpperCase():null,
   geoSource,geoVersion:optional(d.geoVersion),asn:Number.isInteger(d.asn)&&d.asn>0&&d.asn<=4294967295?d.asn:null,
   organization:optional(d.organization),asnSource:optional(d.asnSource),asnVersion:optional(d.asnVersion),lat:null,lng:null};
  if(Number.isFinite(d.lat)&&Number.isFinite(d.lng)&&Math.abs(d.lat)<=90&&Math.abs(d.lng)<=180){tuple.lat=d.lat;tuple.lng=d.lng;}
  tuples.set(JSON.stringify(tuple),tuple);
 }
 result.destinations=[...tuples].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,d])=>d);
 return validateNetworkPattern(result);
}

export function encodeNetworkPattern(pattern){
 validateNetworkPattern(pattern);
 return JSON.stringify(Object.fromEntries(fields.map(key=>[key,key==='destinations'?pattern.destinations.map(d=>Object.fromEntries(destinationFields.map(k=>[k,d[k]]))):pattern[key]])));
}
