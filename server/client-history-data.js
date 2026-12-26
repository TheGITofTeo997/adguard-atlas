import crypto from 'node:crypto';
import {observedClientIdentity,clientIdentityFail as fail} from './client-identity.js';
import {normalizeSegmentAssignment} from '../public/network-segment-live.js';
import {validateNetworkPattern} from './network-history-data.js';
import {normalizeSegmentReceipts,segmentReceiptCount,hasSegmentReceipt} from './segment-history-receipts.js';
export const CLIENT_HISTORY_LIMITS=Object.freeze({hours:49,patternsPerHour:512,clientsPerHour:128,patternBytes:262144,payloadBytes:524288,recentPerClient:8,receiptBytes:65536,readBytes:2097152,clients:2048,firstSeen:16384,databaseBytes:33554432});
export const CLIENT_HOUR=3600000;
// Inactivity TTL, not an absolute age cap: continuously observed identities retain their first date.
export const CLIENT_REGISTRY_IDLE_MS=30*24*CLIENT_HOUR;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const positive=v=>Number.isSafeInteger(v)&&v>0;
export const clientPatternKey=p=>crypto.createHash('sha256').update(JSON.stringify(stable(p))).digest('hex');
export function normalizeClientReceipts(input){try{return normalizeSegmentReceipts(input);}catch{fail('client-history-invalid-receipts');}}
export function canonicalClientPattern(input,instance){
 if(!exact(input,['client','assignment','domain','filteringKnown','acquisitionMode','network'])||input.acquisitionMode!=='live'||![true,false,null].includes(input.filteringKnown))fail('client-history-invalid-pattern');
 const identity=observedClientIdentity(instance,input.client);if(identity.address!==input.client)fail('client-history-noncanonical-address');
 let assignment;try{assignment=input.assignment===null?null:normalizeSegmentAssignment(input.assignment);validateNetworkPattern(input.network);}catch{fail('client-history-invalid-pattern');}
 if(input.assignment!==null&&!assignment||input.network.instance!==instance)fail('client-history-invalid-pattern');
 const domain=input.domain;
 if(typeof domain!=='string'||!domain||domain.length>253||/[\s\p{Cc}\p{Cf}]/u.test(domain)||(domain!=='.'&&(domain!==domain.toLowerCase().replace(/\.$/,'')||!/^[a-z0-9_*.-]+$/.test(domain)||domain.split('.').some(s=>!s||s.length>63)))||input.network.localDomain!==/\.(local|lan|home|arpa|internal|localdomain)\.?$/i.test(domain))fail('client-history-invalid-domain');
 // null assignment means unavailable classification, never invented Unassigned.
 return stable({client:identity.address,assignment,domain,filteringKnown:input.filteringKnown,acquisitionMode:'live',network:input.network});
}
// Absolute hour snapshot with exact first/last times and the latest eight events/client.
// Tickets identify projection admissions. No raw ledger ID, alias, MAC or device inference.
export function canonicalClientHour(input,instance,hour,{receipts}={}){
 const L=CLIENT_HISTORY_LIMITS;if(!Number.isSafeInteger(hour)||hour<0||!Number.isSafeInteger((hour+1)*CLIENT_HOUR)||!exact(input,['patterns','recent'])||!Array.isArray(input.patterns)||input.patterns.length>L.patternsPerHour||!Array.isArray(input.recent)||input.recent.length>L.clientsPerHour*L.recentPerClient)fail('client-history-hour-budget');
 const rows=[],byKey=new Map(),clients=new Map(),descriptors=new Map();let queries=0,patternBytes=2;
 for(const row of input.patterns){
  if(!exact(row,['pattern','count','firstMs','lastMs'])||!positive(row.count)||!Number.isSafeInteger(row.firstMs)||!Number.isSafeInteger(row.lastMs)||row.firstMs<hour*CLIENT_HOUR||row.lastMs>=(hour+1)*CLIENT_HOUR||row.firstMs>row.lastMs||row.count===1&&row.firstMs!==row.lastMs)fail('client-history-invalid-observation');
  const pattern=canonicalClientPattern(row.pattern,instance),key=clientPatternKey(pattern);if(byKey.has(key))fail('client-history-duplicate-pattern');
  queries+=row.count;if(!Number.isSafeInteger(queries))fail('client-history-count-budget');
  if(!clients.has(pattern.client)){if(clients.size>=L.clientsPerHour)fail('client-history-client-budget');clients.set(pattern.client,{queries:0,recent:[],firstMs:row.firstMs,lastMs:row.lastMs});}
  const client=clients.get(pattern.client);client.queries+=row.count;client.firstMs=Math.min(client.firstMs,row.firstMs);client.lastMs=Math.max(client.lastMs,row.lastMs);
  if(pattern.assignment){const {reason,...d}=pattern.assignment,dk=JSON.stringify([d.revision,d.segmentId]),text=JSON.stringify(d);if(descriptors.has(dk)&&descriptors.get(dk)!==text)fail('client-history-assignment-conflict');descriptors.set(dk,text);}
  const item={pattern,count:row.count,firstMs:row.firstMs,lastMs:row.lastMs,key};byKey.set(key,item);rows.push(item);
  patternBytes+=Buffer.byteLength(JSON.stringify({pattern,count:row.count,firstMs:row.firstMs,lastMs:row.lastMs}))+(rows.length>1?1:0);if(patternBytes>L.patternBytes)fail('client-history-pattern-byte-budget');
 }
 const ranges=receipts===undefined?null:normalizeClientReceipts(receipts);if(ranges!==null&&segmentReceiptCount(ranges)!==queries)fail('client-history-receipt-count');
 const recent=[],ids=new Set(),sampleCounts=new Map();
 for(const event of input.recent){
  if(!exact(event,['id','timestampMs','patternKey'])||!positive(event.id)||!Number.isSafeInteger(event.timestampMs)||typeof event.patternKey!=='string'||!/^[a-f0-9]{64}$/.test(event.patternKey)||ids.has(event.id)||ranges!==null&&!hasSegmentReceipt(ranges,event.id))fail('client-history-invalid-recent');
  const row=byKey.get(event.patternKey);if(!row||event.timestampMs<row.firstMs||event.timestampMs>row.lastMs)fail('client-history-invalid-recent');
  const sample=sampleCounts.get(event.patternKey)??{count:0,firstMs:event.timestampMs,lastMs:event.timestampMs};sample.count++;sample.firstMs=Math.min(sample.firstMs,event.timestampMs);sample.lastMs=Math.max(sample.lastMs,event.timestampMs);if(sample.count>row.count)fail('client-history-recent-count');sampleCounts.set(event.patternKey,sample);
  const client=clients.get(row.pattern.client);if(client.recent.length>=L.recentPerClient)fail('client-history-recent-budget');
  const normalized={id:event.id,timestampMs:event.timestampMs,patternKey:event.patternKey};client.recent.push(normalized);recent.push(normalized);ids.add(event.id);
 }
 const order=(a,b)=>b.timestampMs-a.timestampMs||b.id-a.id;
 for(const client of clients.values()){
  if(client.recent.length!==Math.min(client.queries,L.recentPerClient))fail('client-history-recent-count');
  client.recent.sort(order);if(client.recent[0].timestampMs!==client.lastMs)fail('client-history-recent-last');
 }
 for(const [key,sample]of sampleCounts){const row=byKey.get(key);if(sample.count===row.count&&(sample.firstMs!==row.firstMs||sample.lastMs!==row.lastMs))fail('client-history-invalid-recent');}
 rows.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);recent.sort((a,b)=>{const ca=byKey.get(a.patternKey).pattern.client,cb=byKey.get(b.patternKey).pattern.client;return ca<cb?-1:ca>cb?1:order(a,b);});
 const value={patterns:rows.map(({key,...row})=>row),recent},payload=JSON.stringify(value),bytes=Buffer.byteLength(payload);if(bytes>L.payloadBytes)fail('client-history-payload-budget');
 return {payload,bytes,queries,rows,recent,clients,ranges};
}
