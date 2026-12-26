import { normalizeSegmentAssignment } from '../public/network-segment-live.js';
import { validateNetworkPattern } from './network-history-data.js';
export const SEGMENT_HISTORY_LIMITS=Object.freeze({hours:169,patternsPerHour:512,payloadBytes:262144,readBytes:2097152,firstSeen:16384,databaseBytes:33554432});
export const SEGMENT_HOUR=3600000;
export const segmentHistoryFail=code=>{const error=Error(code);error.code=code;throw error;};
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
export function canonicalSegmentHour(input,instance){
 if(!Array.isArray(input)||input.length>SEGMENT_HISTORY_LIMITS.patternsPerHour)segmentHistoryFail('segment-history-pattern-budget');
 const rows=[],seen=new Set(),descriptors=new Map();let queries=0,estimatedBytes=2;
 for(const row of input){
  if(!exact(row,['pattern','count'])||!Number.isSafeInteger(row.count)||row.count<1)segmentHistoryFail('segment-history-invalid-count');
  const p=row.pattern;
  if(!exact(p,['assignment','domain','filteringKnown','acquisitionMode','network'])||p.acquisitionMode!=='live'||![true,false,null].includes(p.filteringKnown))segmentHistoryFail('segment-history-invalid-pattern');
  let assignment;try{assignment=normalizeSegmentAssignment(p.assignment);validateNetworkPattern(p.network);}catch{segmentHistoryFail('segment-history-invalid-pattern');}
  if(!assignment||p.network.instance!==instance||typeof p.domain!=='string'||!p.domain||p.domain.length>253||/[\s\p{Cc}\p{Cf}]/u.test(p.domain)||(p.domain!=='.'&&(p.domain!==p.domain.toLowerCase().replace(/\.$/,'')||!/^[a-z0-9_*.-]+$/.test(p.domain)||p.domain.split('.').some(label=>!label||label.length>63)))||p.network.localDomain!==/\.(local|lan|home|arpa|internal|localdomain)\.?$/i.test(p.domain))segmentHistoryFail('segment-history-invalid-pattern');
  const {reason,...descriptor}=assignment,descriptorKey=JSON.stringify([assignment.revision,assignment.segmentId]),descriptorValue=JSON.stringify(stable(descriptor));
  if(descriptors.has(descriptorKey)&&descriptors.get(descriptorKey)!==descriptorValue)segmentHistoryFail('segment-history-assignment-conflict');descriptors.set(descriptorKey,descriptorValue);
  const pattern=stable({assignment,domain:p.domain,filteringKnown:p.filteringKnown,acquisitionMode:'live',network:p.network}),key=JSON.stringify(pattern);
  if(seen.has(key))segmentHistoryFail('segment-history-duplicate-pattern');seen.add(key);queries+=row.count;if(!Number.isSafeInteger(queries))segmentHistoryFail('segment-history-count-budget');
  estimatedBytes+=Buffer.byteLength(JSON.stringify({pattern,count:row.count}))+(rows.length?1:0);if(estimatedBytes>SEGMENT_HISTORY_LIMITS.payloadBytes)segmentHistoryFail('segment-history-payload-budget');
  rows.push({pattern,count:row.count,key});
 }
 rows.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
 const payload=JSON.stringify(rows.map(({pattern,count})=>({pattern,count}))),bytes=Buffer.byteLength(payload);
 if(bytes>SEGMENT_HISTORY_LIMITS.payloadBytes)segmentHistoryFail('segment-history-payload-budget');
 return {payload,bytes,queries,rows};
}
