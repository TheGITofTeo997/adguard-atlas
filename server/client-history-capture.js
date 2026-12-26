import {SegmentCapture} from './segment-history-capture.js';import {createClientHistoryService} from './client-history-service.js';import {observedClientIdentity} from './client-identity.js';import {normalizeSegmentAssignment} from '../public/network-segment-live.js';
// Reuse reviewed RAM-only admission/copy/queue and ticket/unknown-ACK mechanics.
// Personal source-IP/question projection: runtime construction requires explicit opt-in.
export function createClientCapture(options={}){if(options.enabled!==true||options.mode!=='continuous')return null;return new ClientCapture(options);}
export class ClientCapture extends SegmentCapture{
 constructor(options){super({...options,service:options.service??createClientHistoryService(options)});this.unassociableSourceQueries=0;}
 prepareAssignment(value){return value===undefined||value===null?null:normalizeSegmentAssignment(value);}
 buildPattern(row,domain,network){const identity=observedClientIdentity(this.instance,row.query.client);return {client:identity.address,assignment:row.assignment,domain,filteringKnown:row.filteringKnown,acquisitionMode:'live',network};}
 encodeRow(row,id){return row.sourceExcluded===true?{id,timestampMs:row.timestampMs,mode:'live',sourceExcluded:true}:super.encodeRow(row,id);}
 record(events){
  if(this.stopping)return;
  // Retain only a bounded anonymous exclusion marker, never the unsupported source or its question.
  for(const event of events){if(!this.pending.has(event.id))continue;try{observedClientIdentity(this.instance,event.query?.client);}catch{
   const timestamp=this.pending.get(event.id);this.pending.delete(event.id);this.unassociableSourceQueries++;
   if(timestamp!==event.timestamp||timestamp<this.now()-120000||timestamp>this.now()+2000||this.queue.length>=256||this.bytes+64>1024*1024)this.loss(timestamp);
   else{this.queue.push({timestampMs:timestamp,sourceExcluded:true,size:64});this.bytes+=64;}
  }}
  super.record(events);
 }
 stats(){const value=super.stats();return {...value,lastError:value.lastError?.replace(/^segment-history-/,'client-history-')??null,unassociableSourceQueries:this.unassociableSourceQueries??0,unsupportedSourceCounterScope:'since-process-start-admitted-enrichment',unsupportedSourcePolicy:'observed-ip-only-with-durable-exclusion-marker'};}
}
