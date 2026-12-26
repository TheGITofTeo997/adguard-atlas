import { canonicalNetworkQuery, encodeNetworkPattern } from './network-history-data.js';
import { readNetworkHistory } from './network-history-reader.js';
import { NETWORK_HOUR as H } from './network-history-store.js';
// Only the worker owns these recent-hour aggregates. No M0 ledger access.
export class NetworkHistoryAccumulator{
 constructor(store,{now=Date.now}={}){this.store=store;this.now=now;this.buffers=new Map();this.accepted=0;this.skipped=0;this.errors=0;this.failed=false;}
 gap(from,to){this.store.noteGap(from,to);}
 seed(hour){
  if(this.buffers.has(hour))return this.buffers.get(hour);
  for(const [old,buffer]of this.buffers)if(old<Math.floor(this.now()/H)-1){
   if(buffer.dirty)this.gap(old,old);this.buffers.delete(old);
  }
  if(this.buffers.size>=2)throw Error('Network recent-hour budget');
  let rows,incomplete=false;
  try{rows=readNetworkHistory(this.store.file,{instance:this.store.instance,fromMs:hour*H,toMs:(hour+1)*H},{now:this.now,allowCurrent:true}).rows;}
  catch(error){if(error.code!=='network-history-incomplete')throw error;rows=[];incomplete=true;}
  const values=new Map();let bytes=0;
  for(const row of rows){const key=encodeNetworkPattern(row.query);bytes+=Buffer.byteLength(key);values.set(key,{pattern:row.query,count:row.count});}
  const buffer={values,bytes,dirty:false,incomplete,skipped:0};this.buffers.set(hour,buffer);return buffer;
 }
 record(events,loss=null){
  if(!Array.isArray(events)||events.length>32)throw TypeError('Network event batch budget');
  if(loss)this.gap(loss.from,loss.to);
  let accepted=0,skipped=0;
  for(const event of events){
   const hour=Math.floor(event.timestampMs/H),current=Math.floor(this.now()/H);
   if(event.mode!=='live'||!Number.isSafeInteger(event.timestampMs)||event.timestampMs<this.now()-120000||event.timestampMs>this.now()+2000||hour>current){skipped++;continue;}
   try{
    const buffer=this.seed(hour);
    if(!buffer.dirty){this.store.markPending(hour);buffer.dirty=true;}
    if(buffer.incomplete){buffer.skipped++;skipped++;continue;}
    const pattern=canonicalNetworkQuery(event.query),key=encodeNetworkPattern(pattern),size=Buffer.byteLength(key);
    if(pattern.instance!==this.store.instance)throw TypeError('Network event instance');
    const saved=buffer.values.get(key);
    if(size>this.store.limits.payloadBytes||!saved&&(buffer.values.size>=this.store.limits.hourPatterns||buffer.bytes+size>this.store.limits.writeBytes)){
     buffer.incomplete=true;buffer.skipped++;skipped++;continue;
    }
    if(saved){if(saved.count===Number.MAX_SAFE_INTEGER)throw TypeError('Network count budget');saved.count++;}
    else{buffer.values.set(key,{pattern,count:1});buffer.bytes+=size;}
    accepted++;
   }catch(error){this.failed=true;this.errors++;this.lastError=error.code??'network-history-event-invalid';this.gap(hour,hour);skipped++;}
  }
  this.accepted+=accepted;this.skipped+=skipped;return {accepted,skipped,bufferedHours:this.buffers.size,incompleteHours:[...this.buffers.values()].filter(b=>b.incomplete).length,errors:this.errors,captureError:this.lastError??null};
 }
 flush(force=false){
  const minute=Math.floor(this.now()/60000);if(!force&&minute===this.lastMinute)return {flushed:0};
  this.lastMinute=minute;let flushed=0;
  for(const [hour,buffer]of this.buffers){
   if(!buffer.dirty)continue;
   try{
    if(buffer.incomplete)this.store.markIncomplete(hour,buffer.skipped);
    else this.store.writeHour(hour,[...buffer.values.values()],{skipped:buffer.skipped});
    buffer.dirty=false;flushed++;
   }catch(error){
    this.failed=true;this.errors++;this.lastError=error.code??'network-history-storage-error';
    if(error.code?.includes('budget')){
     this.store.markIncomplete(hour,buffer.skipped);buffer.incomplete=true;buffer.dirty=false;buffer.values.clear();buffer.bytes=0;
    }else throw error;
   }
  }
  this.store.prune();return {flushed,accepted:this.accepted,skipped:this.skipped,errors:this.errors,captureError:this.lastError??null,incompleteHours:[...this.buffers.values()].filter(b=>b.incomplete).length};
 }
 close(clean){this.flush(true);this.store.close({clean:clean&&!this.failed&&![...this.buffers.values()].some(b=>b.dirty)});}
}
