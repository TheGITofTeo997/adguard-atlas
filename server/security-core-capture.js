import {NetworkCapture} from './network-history-capture.js';
import {createSecurityCoreService} from './security-core-service.js';
import {normalizeVolumeRule} from './security-volume.js';
import {normalizeClientInstance,observedClientIdentity} from './client-identity.js';
import {normalizeSegmentAssignment} from '../public/network-segment-live.js';
import {SecurityWindowQuality} from './security-core-quality.js';
export function createSecurityCapture(options={}){return options.enabled===true&&options.mode==='continuous'?new SecurityCapture(options):null;}
// RAM-only postcommit callbacks. Reservations/encoding/SQLite happen after setImmediate.
// No quality certification, baseline training, scheduler, raw scan, resolver or upstream calls.
export class SecurityCapture extends NetworkCapture{
 constructor(options){const bucketMinutes=options.bucketMinutes??5;normalizeVolumeRule({bucketMinutes});normalizeClientInstance(options.instance);if(bucketMinutes<5)throw TypeError('Unsupported capture window');super({...options,service:options.service??createSecurityCoreService({...options,alertCenter:true})});this.width=bucketMinutes*60000;this.duplicates=0;this.qualityTracker=new SecurityWindowQuality({instance:this.instance,bucketMinutes,now:this.now});}
 loss(timestamp,n=1,uncertain=false){if(!Number.isSafeInteger(timestamp)||timestamp<0)return;if(Math.floor(timestamp/this.width)>Math.floor(this.now()/this.width))timestamp=this.now();const from=Math.floor(timestamp/this.width)*this.width;this.lossRange={from:Math.min(from,this.lossRange?.from??from),to:Math.max(from+this.width,this.lossRange?.to??0)};this.qualityTracker?.loss(from,from+this.width);if(uncertain)this.uncertain+=n;else this.dropped+=n;this.failed=true;}
 observeCoverage(batch){const earliest=Math.max(this.started,(Math.floor(this.now()/this.width)-2)*this.width);try{this.qualityTracker.observe(batch);}catch(error){this.loss(earliest,0);this.loss(this.now(),0);throw error;}for(const meta of batch)for(const gap of meta.gaps??[]){const from=Math.max(earliest,gap.from),to=Math.min(this.now()+1,gap.to===gap.from?gap.to+1:gap.to);if(from<to){this.loss(from,0);this.loss(to-1,0);}}}
 windowQuality(from,to,collector){return this.qualityTracker.quality(from,to,{collector,capture:this});}
 admit(entries){if(this.stopping)return;const valid=[];for(const e of entries){if(!Number.isSafeInteger(e.id)||e.id<1||!Number.isSafeInteger(e.timestamp)||e.timestamp<0){this.loss(this.now());continue;}if(e.mode==='live'&&e.timestamp>=this.started&&(e.timestamp<this.now()-120000||e.timestamp>this.now()+2000||Math.floor(e.timestamp/this.width)>Math.floor(this.now()/this.width))){this.loss(e.timestamp);this.ignored++;continue;}if(valid.length>=this.maxPending){this.loss(e.timestamp);continue;}valid.push(e);}super.admit(valid);}
 unavailable(batch){this.lastError='security-core-postcommit-error';for(const row of batch??[]){this.pending.delete(row.id);this.loss(row.timestamp??this.now());}this.schedule();}
 record(events){
  if(this.stopping)return;for(const event of events){const timestamp=this.pending.get(event.id);if(timestamp===undefined)continue;this.pending.delete(event.id);
   try{if(timestamp!==event.timestamp||timestamp<this.now()-120000||timestamp>this.now()+2000)throw Error();const q=event.query;if(!q||typeof q!=='object')throw Error();let size=1024;const query={};for(const field of ['client','domain','recordType','status']){const value=q[field]??null;if(value!==null&&(typeof value!=='string'||value.length>253||/[\p{Cc}\p{Cf}]/u.test(value)))throw Error();query[field]=value;if(value!==null)size+=2*Buffer.byteLength(value)+16;}
    query.filteringKnown=event.filteringKnown===true&&typeof q.filtered==='boolean';query.filtered=query.filteringKnown?q.filtered:null;
    const assignment=event.segmentAssignment==null?null:normalizeSegmentAssignment(event.segmentAssignment);if(event.segmentAssignment!=null&&!assignment)throw Error();
    if(this.queue.length+(this.activeRows?.length??0)>=256||this.bytes+size>1048576)throw Error();this.queue.push({timestampMs:timestamp,query,assignment,size});this.bytes+=size;
   }catch{this.loss(timestamp);}
  }this.schedule();
 }
 encode(row){let client=null;try{client=observedClientIdentity(this.instance,row.query.client).address;}catch{/* Instance counters retain unattributed queries, never unsupported identity strings. */}
  return {id:row.ticket,timestampMs:row.timestampMs,mode:'live',client,assignment:client?row.assignment:null,domain:row.query.domain,recordType:row.query.recordType,status:row.query.status,filteringKnown:row.query.filteringKnown,filtered:row.query.filtered};
 }
 failAttempt(value){this.attemptFailed=true;this.failed=true;this.lastError=value.error??'security-core-capture-error';}
 async drain(){if(this.running)return this.running;this.attemptFailed=false;this.running=(async()=>{
  try{while(this.queue.length||this.lossRange){
   if(this.lossRange){const range=this.lossRange;this.lossRange=null;const value=await this.service.captureLoss(range.from,range.to);if(value.error||value.result?.recorded!==true){this.lossRange={from:Math.min(range.from,this.lossRange?.from??range.from),to:Math.max(range.to,this.lossRange?.to??range.to)};this.failAttempt(value);break;}continue;}
   if(!this.tickets||this.tickets.first>this.tickets.last){const reply=await this.service.reserveTickets();if(reply.error){this.failAttempt(reply);break;}const b=reply.result;if(!Number.isSafeInteger(b?.first)||!Number.isSafeInteger(b?.last)||b.first<1||b.last-b.first!==65535){this.failAttempt({error:'security-core-ticket-protocol'});break;}this.tickets={...b};}
   const rows=this.queue.splice(0,Math.min(32,this.tickets.last-this.tickets.first+1));this.activeRows=rows;const valid=[],events=[];
   for(const row of rows){if(row.timestampMs<this.now()-120000||row.timestampMs>this.now()+2000){this.bytes-=row.size;this.loss(row.timestampMs);continue;}row.ticket??=this.tickets.first++;valid.push(row);events.push(this.encode(row));}this.activeRows=valid;
   if(!events.length){this.activeRows=null;continue;}
   // Persist any newly detected expiry before admitting another valid prefix.
   if(this.lossRange){this.queue.unshift(...valid);this.activeRows=null;continue;}
   let reply;try{reply=await this.service.ingest(events);}catch{reply={error:'security-core-adapter-error',outcome:'unknown'};}
   if(reply.error){if(reply.outcome==='not-started')this.queue.unshift(...valid);else for(const row of valid){this.bytes-=row.size;this.loss(row.timestampMs,1,true);}this.activeRows=null;this.failAttempt(reply);break;}
   const r=reply.result,counts=['accepted','duplicates','ignored','skipped'].map(k=>r?.[k]);if(counts.some(v=>!Number.isSafeInteger(v)||v<0)||counts.reduce((a,b)=>a+b,0)!==events.length){for(const row of valid){this.bytes-=row.size;this.loss(row.timestampMs,1,true);}this.activeRows=null;this.failAttempt({error:'security-core-ingest-protocol'});break;}
   for(const row of valid)this.bytes-=row.size;this.activeRows=null;this.accepted+=r.accepted;this.duplicates+=r.duplicates;this.workerSkipped+=r.skipped;this.incompleteBuckets=r.incompleteBuckets??0;if(r.skipped||r.ignored){for(const row of valid)this.loss(row.timestampMs,0);this.lastError='security-core-admission-loss';}
  }
  if(this.flushRequested&&!this.lossRange&&!this.queue.length&&!this.attemptFailed){this.flushRequested=false;const force=this.forceFlush===true;this.forceFlush=false;const reply=await this.service.flush({force});if(reply.error)this.failAttempt(reply);}
  }catch{for(const row of this.activeRows??[]){this.bytes-=row.size;this.loss(row.timestampMs,1,true);}this.activeRows=null;this.failAttempt({error:'security-core-adapter-error'});}
 })();try{await this.running;}finally{this.running=null;if(!this.attemptFailed&&(this.queue.length||this.lossRange))this.schedule();}}
 flushClosed(){const minute=Math.floor(this.now()/60000);if(this.lastMinute===minute)return;this.lastMinute=minute;this.flushRequested=true;this.schedule();}
 stats(){return {pending:this.pending.size,queued:this.queue.length,inFlightRows:this.activeRows?.length??0,queuedBytes:this.bytes,accepted:this.accepted,duplicates:this.duplicates,dropped:this.dropped,uncertain:this.uncertain,ignored:this.ignored,workerSkipped:this.workerSkipped,incompleteBuckets:this.incompleteBuckets??0,lossPending:Boolean(this.lossRange),failedSinceStart:this.failed,lastError:this.lastError??null,worker:this.service.stats()};}
 close(){this.closeTask??=(async()=>{this.stopping=true;await this.controller?.close();this.discardPending();await this.idle();this.flushRequested=true;this.forceFlush=true;await this.drain();const incomplete=Boolean(this.lossRange||this.queue.length);const reply=await this.service.close({clean:!this.failed&&!incomplete});return {...reply,captureIncomplete:incomplete};})();return this.closeTask;}
}
