import { createNetworkHistoryService } from './network-history-service.js';
const H=3600000,fields=['countryCode','geoSource','geoVersion','asn','organization','asnSource','asnVersion','lat','lng'];
export function createNetworkCapture(options={}){
 if(options.enabled!==true||options.geographyEnabled!==true||options.mode!=='continuous')return null;
 return new NetworkCapture(options);
}
// Post-commit callbacks enqueue only. SQLite and encoding run outside that stack.
export class NetworkCapture{
 constructor({instance,now=Date.now,maxPending=2000,service,...options}){
  if(!Number.isSafeInteger(maxPending)||maxPending<1)throw TypeError('Invalid network admissions');
  Object.assign(this,{instance,now});this.maxPending=Math.min(maxPending,2000);this.started=now();
  this.service=service??createNetworkHistoryService({...options,instance,now,enabled:true,geographyEnabled:true,mode:'continuous'});
  this.pending=new Map();this.queue=[];this.bytes=0;this.accepted=0;this.dropped=0;this.uncertain=0;this.ignored=0;this.workerSkipped=0;this.failed=false;
 }
 loss(timestamp,count=1,uncertain=false){
  const hour=Math.floor(timestamp/H);if(!Number.isSafeInteger(hour))return;
  this.lossRange={from:Math.min(this.lossRange?.from??hour,hour),to:Math.max(this.lossRange?.to??hour,hour)};
  if(uncertain)this.uncertain+=count;else this.dropped+=count;
 }
 admit(entries){
  if(this.stopping)return;
  for(const entry of entries){
   if(entry.mode!=='live'||entry.timestamp<this.started||entry.timestamp<this.now()-120000||entry.timestamp>this.now()+2000){this.ignored++;continue;}
   if(this.pending.size>=this.maxPending&&!this.pending.has(entry.id)){this.loss(entry.timestamp);continue;}
   this.pending.set(entry.id,entry.timestamp);
  }
 }
 dropAdmissions(range){if(range.to>=this.started){this.loss(range.from,range.count);this.loss(range.to,0);}}
 discardPending(){for(const timestamp of this.pending.values())this.loss(timestamp);this.pending.clear();}
 record(events){
  if(this.stopping)return;
  for(const event of events){
   const timestamp=this.pending.get(event.id);if(timestamp===undefined)continue;this.pending.delete(event.id);
   try{
    if(timestamp!==event.timestamp||timestamp<this.now()-120000||timestamp>this.now()+2000||event.observed.size>64||event.answers.length>64)throw TypeError('Network answer budget');
    const query={instance:this.instance,client:event.query.client,domain:event.query.domain,recordType:event.query.recordType,status:event.query.status,
     filtered:event.query.filtered,destinations:[]};let size=1024;
    for(const {ip,destination}of event.answers){
     size+=256;
     if(!event.inferred&&!event.observed.has(ip))continue;
     const d={ip,provenance:event.inferred?'inferred':'observed'};
     for(const key of fields){const value=destination?.[key];d[key]=value??null;}
     query.destinations.push(d);
    }
    for(const item of [query,...query.destinations])for(const value of Object.values(item)){
     if(typeof value==='string'){if(value.length>253||/[\u0000-\u001f\u007f]/.test(value))throw TypeError('Network field budget');size+=2*Buffer.byteLength(value)+16;}
     else if(value!==null&&typeof value!=='number'&&typeof value!=='boolean'&&!Array.isArray(value))throw TypeError('Network field type');
    }
    if(this.queue.length>=256||this.bytes+size>1024*1024)throw TypeError('Network queue budget');
    this.queue.push({timestampMs:timestamp,mode:'live',query,size});this.bytes+=size;
   }catch{this.loss(timestamp);}
  }
  this.schedule();
 }
 schedule(){if(this.scheduled||this.running)return;this.scheduled=true;setImmediate(()=>{this.scheduled=false;void this.drain();});}
 async drain(){
  if(this.running)return this.running;
  this.attemptFailed=false;this.running=(async()=>{
   try{
    while(this.queue.length||this.lossRange){
     const rows=this.queue.splice(0,32);for(const row of rows)this.bytes-=row.size;
     const loss=this.lossRange;this.lossRange=null;
     const events=rows.map(({size,...event})=>event);
     let value;try{value=await this.service.ingest(events,loss);}catch{value={error:'network-history-adapter-error',outcome:'unknown'};}
     if(value.error){
      if(loss)this.lossRange={from:Math.min(loss.from,this.lossRange?.from??loss.from),to:Math.max(loss.to,this.lossRange?.to??loss.to)};
      for(const row of rows)this.loss(row.timestampMs,1,value.outcome==='unknown');
      this.failed=true;this.attemptFailed=true;this.lastError=value.error;break;
     }
     this.accepted+=value.result.accepted;this.workerSkipped+=value.result.skipped;this.incompleteHours=value.result.incompleteHours??0;
     if(value.result.errors){this.failed=true;this.lastError=value.result.captureError??'network-history-capture-error';}
    }
    if(this.tickRequested&&!this.lossRange){
     this.tickRequested=false;const result=await this.service.tick({force:this.forceTick===true});this.forceTick=false;
     if(result.error||result.result?.errors){this.failed=true;this.lastError=result.error??result.result.captureError??'network-history-capture-error';}
     this.incompleteHours=result.result?.incompleteHours??this.incompleteHours??0;
    }
   }catch{this.failed=true;this.lastError='network-history-adapter-error';}
  })();
  try{await this.running;}finally{this.running=null;if(!this.attemptFailed&&(this.queue.length||this.lossRange))this.schedule();}
 }
 flushClosed(){
  const minute=Math.floor(this.now()/60000);if(this.lastMinute===minute)return;
  this.lastMinute=minute;this.tickRequested=true;this.schedule();
 }
 async idle(){if(this.scheduled)await new Promise(resolve=>setImmediate(resolve));await this.running;}
 stats(){return {pending:this.pending.size,queued:this.queue.length,queuedBytes:this.bytes,accepted:this.accepted,dropped:this.dropped,uncertain:this.uncertain,ignored:this.ignored,failedSinceStart:this.failed,incompleteBufferedHours:this.incompleteHours??0,workerSkipped:this.workerSkipped,lastError:this.lastError??null,worker:this.service.stats()};}
 close(){
  this.closeTask??=(async()=>{this.stopping=true;this.discardPending();await this.idle();this.tickRequested=true;this.forceTick=true;await this.drain();
   return this.service.close({clean:!this.failed&&!this.lossRange&&!this.queue.length});})();
  return this.closeTask;
 }
}
