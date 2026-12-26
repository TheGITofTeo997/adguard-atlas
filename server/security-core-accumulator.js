import {SecurityAggregationBucket} from './security-aggregation.js';
import {hasSegmentReceipt} from './segment-history-receipts.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
// Worker-only. Durable pending precedes RAM mutation; no implicit coverage certification or eviction.
export class SecurityCoreAccumulator{
 constructor(store,{now=Date.now}={}){Object.assign(this,{store,now,width:store.width});this.buffers=new Map();this.loss=null;this.failed=false;}
 noteLoss(from,to){this.failed=true;this.loss={from:Math.min(from,this.loss?.from??from),to:Math.max(to,this.loss?.to??to)};for(const [start,b]of this.buffers)if(start<to&&start+this.width>from){b.invalid=true;b.dirty=false;}this.retryLoss();}
 retryLoss(){if(!this.loss)return true;try{this.store.noteLoss(this.loss.from,this.loss.to);this.loss=null;return true;}catch{return false;}}
 seed(from){if(this.buffers.has(from))return this.buffers.get(from);if(this.buffers.size>=2)fail('security-core-buffer-budget');const saved=this.store.readHot(from);if(saved?.pending||saved?.incomplete||saved?.finalized)fail('security-core-unavailable-bucket');const value={bucket:saved?.checkpoint?SecurityAggregationBucket.restore(saved.checkpoint):new SecurityAggregationBucket({instance:this.store.instance,fromMs:from,bucketMinutes:this.store.bucketMinutes}),sequence:saved?.sequence??0,dirty:false,invalid:false};this.buffers.set(from,value);return value;}
 retire(){const current=Math.floor(this.now()/this.width)*this.width;for(const [from,b]of this.buffers)if(from<current-this.width){if(b.dirty)this.flushOne(from,b);if(this.loss)fail('security-core-loss-pending');if(!b.dirty)this.buffers.delete(from);}this.store.prune();}
 record(events){
  if(!Array.isArray(events)||events.length>32)fail('security-core-event-budget');if(!this.retryLoss())fail('security-core-loss-pending');this.retire();let accepted=0,duplicates=0,ignored=0,skipped=0;
  for(const e of events){
   if(this.loss)break;
   if(e?.mode==='backfill'){ignored++;continue;}
   const validTime=Number.isSafeInteger(e?.timestampMs)&&e.timestampMs>=0,from=validTime?Math.floor(e.timestampMs/this.width)*this.width:Math.floor(this.now()/this.width)*this.width;
   if(!validTime||e.mode!=='live'||e.timestampMs>this.now()+2000||from>Math.floor(this.now()/this.width)*this.width){this.noteLoss(Math.floor(this.now()/this.width)*this.width,(Math.floor(this.now()/this.width)+1)*this.width);skipped++;continue;}
   try{
    if(e.timestampMs<this.now()-120000)fail('security-core-admission-expired');
    const b=this.seed(from);if(b.invalid)fail('security-core-incomplete');
    const other=[...this.buffers].find(([start,value])=>start!==from&&hasSegmentReceipt(value.bucket.receipts,e.id));if(other){this.noteLoss(Math.min(from,other[0]),Math.max(from,other[0])+this.width);skipped++;continue;}
    if(hasSegmentReceipt(b.bucket.receipts,e.id)){duplicates++;continue;}
    if(!b.dirty){this.store.begin(from,b.sequence+1);b.dirty=true;}
    const result=b.bucket.record([e]);accepted+=result.accepted;duplicates+=result.duplicates;
   }catch{this.noteLoss(from,from+this.width);skipped++;}
   if(this.loss)break; // No more admissions until loss is durable.
  }
  if(this.loss)fail('security-core-loss-pending');return {accepted,duplicates,ignored,skipped,durability:'worker-memory-pending',...this.stats()};
 }
 flushOne(from,b){if(!b.dirty||b.invalid)return false;try{this.store.writeHot(b.sequence+1,b.bucket.checkpoint());b.sequence++;b.dirty=false;return true;}catch{this.noteLoss(from,from+this.width);return false;}}
 flush({force=false}={}){if(!this.retryLoss())fail('security-core-loss-pending');this.retire();const minute=Math.floor(this.now()/60000);if(!force&&this.lastMinute===minute)return {flushed:0,...this.stats()};this.lastMinute=minute;let flushed=0;for(const [from,b]of this.buffers)if(this.flushOne(from,b))flushed++;if(this.loss)fail('security-core-loss-pending');return {flushed,durability:'sqlite-checkpoint',...this.stats()};}
 stats(){return {bufferedBuckets:this.buffers.size,dirtyBuckets:[...this.buffers.values()].filter(b=>b.dirty).length,incompleteBuckets:[...this.buffers.values()].filter(b=>b.invalid).length,lossPending:Boolean(this.loss),failedSinceStart:this.failed};}
 abandon(from){if(!Number.isSafeInteger(from)||from<0||from%this.width||from>Math.floor(this.now()/this.width)*this.width)fail('security-core-bucket-range');this.noteLoss(from,from+this.width);if(this.loss)fail('security-core-loss-pending');this.store.discard(from);this.buffers.delete(from);return {abandoned:true,...this.stats()};}
 close(clean=false){try{this.flush({force:true});}finally{this.store.close({clean:clean&&!this.failed&&!this.loss&&![...this.buffers.values()].some(b=>b.dirty)});}}
}
