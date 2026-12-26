import { normalizeSegmentAssignment, segmentFilterKey } from './network-segment-live.js';
import { compileGeographyEvaluation } from './geography-filters.js';

const encoder=new TextEncoder();
const fields=['domain','clientIp','queryType','status','filtered','filteringKnown'];
const identity=m=>JSON.stringify([m.timestamp,...fields.map(key=>m.data?.[key])]);

// Stores complete query groups. Capacity and incomplete observations stay explicit.
export class LiveGeographyQueries {
  constructor({maxQueries=1000,maxPending=128,maxBytes=2*1024**2,maxAgeMs=60000,pendingMs=5000,now=Date.now}={}){
    for(const n of [maxQueries,maxPending,maxBytes,maxAgeMs,pendingMs])if(!Number.isSafeInteger(n)||n<1)throw TypeError('Invalid live query budget');
    Object.assign(this,{maxQueries,maxPending,maxBytes,maxAgeMs,pendingMs,now});
    this.records=new Map();this.pending=new Map();this.seen=new Map();this.bytes=0;
    this.incomplete=0;this.omitted=0;this.evicted=0;
  }
  expire(){
    const now=this.now();
    for(const [id,p] of this.pending)if(now-p.at>=this.pendingMs){this.bytes-=p.bytes;this.pending.delete(id);this.incomplete++;}
    for(const [id,p] of this.records)if(now-p.at>=this.maxAgeMs){this.bytes-=p.bytes;this.records.delete(id);this.evicted++;}
  }
  accept(message){
    this.expire();
    const id=message?.queryId,batch=message?.queryBatch;
    if(typeof id!=='string'||!id||id.length>256||!batch||!Number.isInteger(batch.index)||!Number.isInteger(batch.size)||
       batch.size<1||batch.size>64||batch.index<0||batch.index>=batch.size||
       typeof batch.instance!=='string'||!batch.instance||batch.instance.length>128||
       !message.data||typeof message.data.domain!=='string'||typeof message.timestamp!=='string'||message.timestamp.length>40||!Number.isFinite(Date.parse(message.timestamp))){
      this.omitted++;return {state:'unavailable'};
    }
    if(this.seen.has(id))return {state:'duplicate'};
    let segmentAssignment;
    try { segmentAssignment = normalizeSegmentAssignment(message.segmentAssignment); } catch { this.omitted++; return {state:'unavailable'}; }
    const segmentIdentity=JSON.stringify(segmentAssignment);
    let size;
    try{size=encoder.encode(JSON.stringify(message)).length;}catch{this.omitted++;return {state:'unavailable'};}
    if(size>16384){this.omitted++;return {state:'budget-exceeded'};}
    let p=this.pending.get(id);
    if(!p){
      if(this.pending.size>=this.maxPending){this.omitted++;return {state:'budget-exceeded'};}
      p={segmentAssignment,segmentIdentity,acquisitionMode:batch.acquisitionMode??'unknown',at:this.now(),bytes:0,size:batch.size,instance:batch.instance,identity:identity(message),frames:new Map()};
      this.pending.set(id,p);
    }
    if(p.segmentIdentity!==segmentIdentity||p.acquisitionMode!==(batch.acquisitionMode??'unknown')||p.size!==batch.size||p.instance!==batch.instance||p.identity!==identity(message)){
      this.bytes-=p.bytes;this.pending.delete(id);this.incomplete++;return {state:'inconsistent'};
    }
    if(p.frames.has(batch.index))return {state:'duplicate'};
    // Evict old complete queries first. Pending groups cannot exceed the same byte budget.
    while(this.bytes+size>this.maxBytes&&this.records.size){
      const oldest=this.records.keys().next().value,record=this.records.get(oldest);
      this.bytes-=record.bytes;this.records.delete(oldest);this.evicted++;
    }
    if(this.bytes+size>this.maxBytes){this.bytes-=p.bytes;this.pending.delete(id);this.omitted++;return {state:'budget-exceeded'};}
    p.frames.set(batch.index,message);p.bytes+=size;this.bytes+=size;
    if(p.frames.size!==p.size)return {state:'pending'};
    p.messages=Array.from({length:p.size},(_,index)=>p.frames.get(index));
    delete p.frames;
    const first=p.messages[0],d=first.data;
    p.query={...(p.segmentAssignment?{segment:segmentFilterKey(p.segmentAssignment),segmentAssignment:p.segmentAssignment}:{}),acquisitionMode:p.acquisitionMode,instance:p.instance,timestampMs:Date.parse(first.timestamp),domain:d.domain,client:d.clientIp,
      recordType:String(d.queryType??'').split('→')[0],status:d.status,filtered:d.filtered,filteringKnown:d.filteringKnown,
      destinations:p.messages.map(m=>({...m.destination,provenance:m.data.provenance}))};
    this.pending.delete(id);this.records.set(id,p);this.seen.set(id,true);
    if(this.seen.size>2000)this.seen.delete(this.seen.keys().next().value);
    while(this.records.size>this.maxQueries){
      const oldest=this.records.keys().next().value;this.bytes-=this.records.get(oldest).bytes;this.records.delete(oldest);this.evicted++;
    }
    return {state:'complete',record:p};
  }
  snapshot(filters={}, {include=()=>true}={}){
    this.expire();
    const evaluate=compileGeographyEvaluation(filters);
    const result={queries:[],unknown:0,excluded:0,pending:this.pending.size,incomplete:this.incomplete,
      omitted:this.omitted,evicted:this.evicted,bytes:this.bytes,coverage:'partial'};
    const destinationFiltered=['country','asn','provider'].some(key=>Object.hasOwn(filters,key));
    for(const [id,record] of this.records){
      if(!include(record.query)){result.excluded++;continue;}
      const match=evaluate(record.query);
      if(match.state==='unknown'){result.unknown++;continue;}
      if(match.state!=='match'){result.excluded++;continue;}
      result.queries.push({id,receivedAt:record.at,query:record.query,messages:destinationFiltered?
        match.matchingDestinationIndexes.map(index=>record.messages[index]):record.messages});
    }
    return result;
  }
}
