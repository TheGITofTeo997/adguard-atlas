import { canonicalSegmentHour,SEGMENT_HOUR as H,SEGMENT_HISTORY_LIMITS as L,segmentHistoryFail as fail } from './segment-history-data.js';
import { addSegmentReceipt,hasSegmentReceipt,normalizeSegmentReceipts } from './segment-history-receipts.js';
export class SegmentHistoryAccumulator {
 constructor(store,{now=Date.now}={}){Object.assign(this,{store,now});this.buffers=new Map();this.accepted=0;this.duplicates=0;this.ignored=0;this.skipped=0;this.errors=0;this.failed=false;this.lossRange=null;this.unpersistedLoss=null;this.recent();}
 invalidate(hour,error='segment-history-incomplete-hour'){
  const buffer=this.buffers.get(hour);if(buffer){buffer.incomplete=true;buffer.dirty=false;}
  this.lossRange={fromHour:Math.min(hour,this.lossRange?.fromHour??hour),toHour:Math.max(hour,this.lossRange?.toHour??hour)};
  this.failed=true;this.errors++;this.lastError=error;
  try{this.store.markGap(hour,{incomplete:true});}catch(cause){this.unpersistedLoss={fromHour:Math.min(hour,this.unpersistedLoss?.fromHour??hour),toHour:Math.max(hour,this.unpersistedLoss?.toHour??hour)};this.lastError=cause.code==='ATLAS_STORAGE_PRESSURE'?'segment-history-storage-pressure':'segment-history-pending-storage-error';}
 }
 retryLoss(){if(!this.unpersistedLoss)return true;try{this.store.noteLoss(this.unpersistedLoss.fromHour,this.unpersistedLoss.toHour);this.unpersistedLoss=null;return true;}catch(error){this.lastError=error.code==='ATLAS_STORAGE_PRESSURE'?'segment-history-storage-pressure':'segment-history-pending-storage-error';return false;}}
 seed(hour){
  if(this.buffers.has(hour))return this.buffers.get(hour);
  if(this.buffers.size>=2)fail('segment-history-buffer-budget');
  const saved=this.store.loadHour(hour),data=canonicalSegmentHour(saved.rows,this.store.instance);
  const buffer={sequence:saved.sequence,values:new Map(data.rows.map(row=>[row.key,{pattern:row.pattern,count:row.count}])),bytes:data.bytes,
   receipts:normalizeSegmentReceipts(saved.receipts??[]),dirty:false,untracked:saved.receipts===null&&data.queries>0,incomplete:saved.incomplete||saved.pending,descriptors:new Map()};
  for(const row of data.rows){const {reason,...d}=row.pattern.assignment;buffer.descriptors.set(JSON.stringify([d.revision,d.segmentId]),JSON.stringify(d));}
  this.buffers.set(hour,buffer);if(buffer.incomplete)this.invalidate(hour,'segment-history-untracked-or-incomplete-hour');return buffer;
 }
 recent(){
  const current=Math.floor(this.now()/H);
  for(const [hour,buffer]of this.buffers)if(hour<current-1){if(buffer.dirty)this.flushBuffer(hour,buffer);this.buffers.delete(hour);}
  this.seed(current-1);this.seed(current);
 }
 record(events,loss=null){
  if(!Array.isArray(events)||events.length>32)fail('segment-history-event-budget');if(!this.retryLoss()){this.skipped+=events.length;return {accepted:0,duplicates:0,ignored:0,skipped:events.length,durability:'worker-memory-pending',...this.stats()};}const current=Math.floor(this.now()/H);let accepted=0,duplicates=0,ignored=0,skipped=0;
  if(loss){if(!Number.isSafeInteger(loss.fromHour)||!Number.isSafeInteger(loss.toHour)||loss.fromHour>loss.toHour)fail('segment-history-invalid-loss');const from=Math.max(current-168,loss.fromHour),to=Math.min(current,loss.toHour);if(from<=to){this.lossRange={fromHour:Math.min(from,this.lossRange?.fromHour??from),toHour:Math.max(to,this.lossRange?.toHour??to)};for(const [h,b]of this.buffers)if(h>=from&&h<=to){b.incomplete=true;b.dirty=false;}this.unpersistedLoss={fromHour:Math.min(from,this.unpersistedLoss?.fromHour??from),toHour:Math.max(to,this.unpersistedLoss?.toHour??to)};this.failed=true;this.errors++;this.lastError='segment-history-capture-loss';if(!this.retryLoss()){this.skipped+=events.length;return {accepted:0,duplicates:0,ignored:0,skipped:events.length,durability:'worker-memory-pending',...this.stats()};}}}
  // Declare incoming loss before rollover can flush/advance last_flush for an older buffer.
  this.recent();
  for(const event of events){
   if(event?.mode!=='live'||!Number.isSafeInteger(event.timestampMs)||event.timestampMs<this.now()-120000||event.timestampMs>this.now()+2000||Math.floor(event.timestampMs/H)>current){ignored++;continue;}
   const hour=Math.floor(event.timestampMs/H),buffer=this.buffers.get(hour);if(!buffer||buffer.incomplete){skipped++;continue;}if(buffer.untracked){this.invalidate(hour,'segment-history-untracked-hour');skipped++;continue;}
   try{
    if(!Number.isSafeInteger(event.id)||event.id<1)fail('segment-history-invalid-event-id');
    const found=[...this.buffers].find(([,b])=>hasSegmentReceipt(b.receipts,event.id));
    if(found){if(found[0]!==hour){this.invalidate(found[0],'segment-history-event-hour-conflict');this.invalidate(hour,'segment-history-event-hour-conflict');skipped++;}else duplicates++;continue;}
    const data=canonicalSegmentHour([{pattern:event.pattern,count:1}],this.store.instance),row=data.rows[0],key=row.key,prior=buffer.values.get(key),ranges=addSegmentReceipt(buffer.receipts,event.id).ranges;
    if(!buffer.dirty){this.store.beginHour(hour,buffer.sequence+1);buffer.dirty=true;}
    const count=(prior?.count??0)+1;if(!Number.isSafeInteger(count))fail('segment-history-count-budget');
    const bytes=buffer.bytes+(prior?String(count).length-String(prior.count).length:Buffer.byteLength(JSON.stringify({pattern:row.pattern,count}))+(buffer.values.size?1:0));
    if(bytes>L.payloadBytes||!prior&&buffer.values.size>=L.patternsPerHour)fail('segment-history-pattern-or-byte-budget');
    const {reason,...descriptor}=row.pattern.assignment,descriptorKey=JSON.stringify([descriptor.revision,descriptor.segmentId]),value=JSON.stringify(descriptor);
    if(buffer.descriptors.has(descriptorKey)&&buffer.descriptors.get(descriptorKey)!==value)fail('segment-history-assignment-conflict');
    buffer.descriptors.set(descriptorKey,value);buffer.values.set(key,{pattern:row.pattern,count});buffer.receipts=ranges;buffer.bytes=bytes;accepted++;
   }catch(error){this.invalidate(hour,/^segment-history-[a-z-]+$/.test(error.code)?error.code:'segment-history-event-invalid');skipped++;}
  }
  this.accepted+=accepted;this.duplicates+=duplicates;this.ignored+=ignored;this.skipped+=skipped;
  return {accepted,duplicates,ignored,skipped,durability:'worker-memory-pending',...this.stats()};
 }
 flushBuffer(hour,buffer){
  if(!buffer.dirty||buffer.incomplete)return false;
  try{this.store.writeHour(hour,buffer.sequence+1,[...buffer.values.values()],{receipts:buffer.receipts});buffer.sequence++;buffer.dirty=false;return true;}
  catch(error){this.invalidate(hour,/^segment-history-[a-z-]+$/.test(error.code)?error.code:'segment-history-storage-error');return false;}
 }
 flush(force=false){
  if(!this.retryLoss())fail(this.lastError);this.recent();const minute=Math.floor(this.now()/60000);if(!force&&minute===this.lastMinute)return {flushed:0,...this.stats()};this.lastMinute=minute;
  let flushed=0;for(const [hour,buffer]of this.buffers)if(this.flushBuffer(hour,buffer))flushed++;
  if(!this.retryLoss())fail(this.lastError);this.store.prune();return {flushed,durability:'sqlite-snapshots',...this.stats()};
 }
 assertReadable(from,to){if(this.lossRange&&this.lossRange.fromHour<to&&this.lossRange.toHour>=from)fail('segment-history-incomplete-hour');for(const [hour,b]of this.buffers)if(hour>=from&&hour<to){if(b.incomplete)fail('segment-history-incomplete-hour');if(b.dirty)fail('segment-history-pending');}}
 stats(){return {totalAccepted:this.accepted,totalDuplicates:this.duplicates,totalIgnored:this.ignored,totalSkipped:this.skipped,bufferedHours:this.buffers.size,dirtyHours:[...this.buffers.values()].filter(b=>b.dirty).length,incompleteHours:[...this.buffers.values()].filter(b=>b.incomplete).length,errors:this.errors,lastError:this.lastError??null,lossRange:this.lossRange,lossPending:Boolean(this.unpersistedLoss)};}
 close(clean=false){try{this.flush(true);}finally{this.store.close({clean:clean&&!this.failed&&![...this.buffers.values()].some(b=>b.dirty)});}}
}
