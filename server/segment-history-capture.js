import { domainToASCII } from 'node:url';
import { NetworkCapture } from './network-history-capture.js';
import { createSegmentHistoryService } from './segment-history-service.js';
import { canonicalNetworkQuery } from './network-history-data.js';
import { normalizeSegmentAssignment } from '../public/network-segment-live.js';
export function createSegmentCapture(options={}){
 if(options.enabled!==true||options.segmentsEnabled!==true||options.geographyEnabled!==true||options.mode!=='continuous')return null;
 return new SegmentCapture(options);
}
// Reuse bounded admission/copy/close mechanics, not the network projection's privacy contract.
// Callback work is RAM only. Canonical encoding, reservations and SQLite run after setImmediate.
export class SegmentCapture extends NetworkCapture{
 constructor(options){super({...options,service:options.service??createSegmentHistoryService(options)});}
 admit(entries){
  const valid=[];
  for(const entry of entries){
   if(!Number.isSafeInteger(entry.id)||entry.id<1||!Number.isSafeInteger(entry.timestamp)){this.failed=true;continue;}
   if(Math.floor(entry.timestamp/3600000)>Math.floor(this.now()/3600000)){this.ignored++;continue;}
   valid.push(entry);
  }
  super.admit(valid);
 }
 unavailable(batch){this.failed=true;this.lastError='segment-history-postcommit-error';for(const row of batch??[]){this.pending.delete(row.id);this.loss(row.timestamp??this.now());}this.schedule();}
 prepareAssignment(value){const assignment=normalizeSegmentAssignment(value);if(!assignment)throw TypeError();return assignment;}
 buildPattern(row,domain,network){return {assignment:row.assignment,domain,filteringKnown:row.filteringKnown,acquisitionMode:'live',network};}
 encodeRow(row,id){
  const raw=row.query.domain;if(typeof raw!=='string')throw TypeError();
  const domain=raw==='.'?'.':domainToASCII(raw.toLowerCase().replace(/\.$/,'' )).toLowerCase();
  const network=canonicalNetworkQuery({...row.query,domain:domain==='.'?'root.example':domain});
  return {id,timestampMs:row.timestampMs,mode:'live',pattern:this.buildPattern(row,domain,network)};
 }
 record(events){
  if(this.stopping)return;
  for(const event of events){
   const timestamp=this.pending.get(event.id);if(timestamp===undefined)continue;
   let assignment;try{assignment=this.prepareAssignment(event.segmentAssignment);}
   catch{this.pending.delete(event.id);this.loss(timestamp);continue;}
   const length=this.queue.length;
   super.record([event]);
   if(this.queue.length>length){
    const row=this.queue.at(-1),extra=1024; // Eight bounded assignment fields plus JSON punctuation.
    if(this.bytes+extra>1024*1024){this.queue.pop();this.bytes-=row.size;this.loss(timestamp);}
    else {row.assignment=assignment;row.filteringKnown=event.filteringKnown===true;row.size+=extra;this.bytes+=extra;}
   }
  }
  this.schedule();
 }
 async drain(){
  if(this.running)return this.running;
  this.attemptFailed=false;
  this.running=(async()=>{
   try{
    while(this.queue.length||this.lossRange){
     // Persist losses before admitting more events or advancing last_flush.
     if(this.lossRange){
      const loss=this.lossRange;this.lossRange=null;
      const value=await this.service.ingest([],{fromHour:loss.from,toHour:loss.to});
      if(value.error||value.result?.lossPending){
       this.lossRange={from:Math.min(loss.from,this.lossRange?.from??loss.from),to:Math.max(loss.to,this.lossRange?.to??loss.to)};
       this.failAttempt(value);break;
      }
      this.incompleteHours=value.result?.incompleteHours??this.incompleteHours??0;
      continue;
     }
     if(!this.tickets||this.tickets.first>this.tickets.last){
      const value=await this.service.reserveTickets();
      if(value.error){this.failAttempt(value);break;}
      const block=value.result;
      if(!Number.isSafeInteger(block?.first)||!Number.isSafeInteger(block?.last)||block.first<1||block.last-block.first!==65535){this.failAttempt({error:'segment-history-ticket-protocol'});break;}
      this.tickets={...block};
     }
     const rows=this.queue.splice(0,Math.min(32,this.tickets.last-this.tickets.first+1)),events=[];
     for(const row of rows){
      this.bytes-=row.size;
      try{
       if(row.timestampMs<this.now()-120000||row.timestampMs>this.now()+2000)throw TypeError('Expired admission');
       events.push(this.encodeRow(row,this.tickets.first++));
      }catch{this.loss(row.timestampMs);}
     }
     if(!events.length)continue;
     const loss=this.lossRange;this.lossRange=null;
     let value;try{value=await this.service.ingest(events,loss?{fromHour:loss.from,toHour:loss.to}:null);}catch{value={error:'segment-history-adapter-error',outcome:'unknown'};}
     if(value.error||value.result?.lossPending){if(loss)this.lossRange={from:Math.min(loss.from,this.lossRange?.from??loss.from),to:Math.max(loss.to,this.lossRange?.to??loss.to)};for(const row of rows)this.loss(row.timestampMs,1,value.outcome==='unknown');this.failAttempt(value);break;}
     this.accepted+=value.result.accepted??0;this.workerSkipped+=value.result.skipped??0;
     if(value.result.ignored){
      // Only live admitted events are sent: a worker time-gate miss is now capture loss.
      this.workerIgnored=(this.workerIgnored??0)+value.result.ignored;this.dropped+=value.result.ignored;
      for(const row of rows)this.loss(row.timestampMs,0);
      this.failed=true;this.lastError='segment-history-admission-expired';
     }
     this.incompleteHours=value.result.incompleteHours??0;
     if(value.result.errors){this.failed=true;this.lastError=value.result.lastError??'segment-history-capture-error';}
    }
    if(this.tickRequested&&!this.lossRange&&!this.queue.length&&!this.attemptFailed){
     this.tickRequested=false;const result=await this.service.tick({force:this.forceTick===true});this.forceTick=false;
     if(result.error||result.result?.errors)this.failAttempt(result);
     this.incompleteHours=result.result?.incompleteHours??this.incompleteHours??0;
    }
   }catch{
    // Unknown RPC outcome is never retried with newly allocated IDs.
    this.failed=true;this.attemptFailed=true;this.lastError='segment-history-adapter-error';
    this.loss(this.now(),0,true);
   }
  })();
  try{await this.running;}finally{this.running=null;if(!this.attemptFailed&&(this.queue.length||this.lossRange))this.schedule();}
 }
 failAttempt(value){this.failed=true;this.attemptFailed=true;this.lastError=value.error??value.result?.lastError??'segment-history-capture-error';}
 stats(){return {...super.stats(),workerIgnored:this.workerIgnored??0};}
}
