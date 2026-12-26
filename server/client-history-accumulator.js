import {canonicalClientHour,canonicalClientPattern,clientPatternKey,normalizeClientReceipts,CLIENT_HISTORY_LIMITS as L,CLIENT_HOUR as H} from './client-history-data.js';
import {clientIdentityFail as fail} from './client-identity.js';
import {addSegmentReceipt,hasSegmentReceipt} from './segment-history-receipts.js';
const bytes=v=>Buffer.byteLength(JSON.stringify(v)),baseBytes=bytes({patterns:[],recent:[]}),order=(a,b)=>b.timestampMs-a.timestampMs||b.id-a.id;
const code=e=>e.code==='ATLAS_STORAGE_PRESSURE'?'client-history-storage-pressure':/^client-history-[a-z-]+$/.test(e.code)?e.code:/^segment-history-[a-z-]+$/.test(e.code)?e.code.replace('segment-history-','client-history-'):'client-history-event-invalid';
export class ClientHistoryAccumulator{
 constructor(store,{now=Date.now}={}){Object.assign(this,{store,now});this.buffers=new Map();this.accepted=0;this.duplicates=0;this.ignored=0;this.skipped=0;this.errors=0;this.failed=false;this.lossRange=null;this.unpersistedLoss=null;this.recent();}
 loss(from,to,error='client-history-capture-loss'){
  const current=Math.floor(this.now()/H);from=Math.max(current-48,from);to=Math.min(current,to);if(from>to)return;
  this.lossRange={fromHour:Math.min(from,this.lossRange?.fromHour??from),toHour:Math.max(to,this.lossRange?.toHour??to)};
  this.unpersistedLoss={fromHour:Math.min(from,this.unpersistedLoss?.fromHour??from),toHour:Math.max(to,this.unpersistedLoss?.toHour??to)};
  for(const [h,b]of this.buffers)if(h>=from&&h<=to){b.incomplete=true;b.dirty=false;}
  this.failed=true;this.errors++;this.lastError=error;this.retryLoss();
 }
 retryLoss(){if(!this.unpersistedLoss)return true;try{this.store.noteLoss(this.unpersistedLoss.fromHour,this.unpersistedLoss.toHour);this.unpersistedLoss=null;return true;}catch(error){this.lastError=code(error);return false;}}
 seed(hour){
  if(this.buffers.has(hour))return this.buffers.get(hour);if(this.buffers.size>=2)fail('client-history-buffer-budget');
  const saved=this.store.loadHour(hour),data=canonicalClientHour({patterns:saved.patterns,recent:saved.recent},this.store.instance,hour,{receipts:saved.receipts});
  const b={sequence:saved.sequence,queries:data.queries,values:new Map(),clients:new Map(),descriptors:new Map(),receipts:normalizeClientReceipts(saved.receipts),patternBytes:2,indexedBytes:0,dirty:false,incomplete:saved.pending||saved.incomplete,sourceExcluded:saved.sourceExcluded===true};
  for(const row of data.rows){const {key,...value}=row;b.values.set(key,value);b.patternBytes+=bytes(value)+(b.values.size>1?1:0);const info=b.clients.get(row.pattern.client)??{queries:0,patterns:0,recent:[]};info.queries+=row.count;info.patterns++;b.clients.set(row.pattern.client,info);if(row.pattern.assignment){const {reason,...d}=row.pattern.assignment;b.descriptors.set(JSON.stringify([d.revision,d.segmentId]),JSON.stringify(d));}}
  for(const [client,info]of b.clients){info.recent=data.clients.get(client).recent;const patterns=[...b.values.values()].filter(r=>r.pattern.client===client);b.indexedBytes+=bytes({patterns,recent:info.recent});}
  this.buffers.set(hour,b);if(b.incomplete)this.loss(hour,hour,'client-history-recovered-incomplete');return b;
 }
 recent(){const current=Math.floor(this.now()/H);for(const [hour,b]of this.buffers)if(hour<current-1){if(b.dirty)this.flushBuffer(hour,b);this.buffers.delete(hour);}this.seed(current-1);this.seed(current);}
 record(events,loss=null){
  if(!Array.isArray(events)||events.length>32)fail('client-history-event-budget');
  if(loss){if(!Number.isSafeInteger(loss.fromHour)||!Number.isSafeInteger(loss.toHour)||loss.fromHour>loss.toHour)fail('client-history-invalid-loss');this.loss(loss.fromHour,loss.toHour);}
  if(!this.retryLoss()){this.skipped+=events.length;return {accepted:0,duplicates:0,ignored:0,skipped:events.length,durability:'worker-memory-pending',...this.stats()};}
  // Loss must be durable before rollover can flush old buffers/advance last_flush.
  this.recent();const current=Math.floor(this.now()/H);let accepted=0,duplicates=0,ignored=0,skipped=0;
  for(const event of events){
   if(event?.mode!=='live'||!Number.isSafeInteger(event.timestampMs)||event.timestampMs<this.now()-120000||event.timestampMs>this.now()+2000||Math.floor(event.timestampMs/H)>current){ignored++;continue;}
   const hour=Math.floor(event.timestampMs/H),b=this.buffers.get(hour);if(!b||b.incomplete){skipped++;continue;}
   try{
    if(!Number.isSafeInteger(event.id)||event.id<1)fail('client-history-invalid-event-id');
    if(event.sourceExcluded===true){
     if(Object.keys(event).length!==4||!['id','timestampMs','mode','sourceExcluded'].every(k=>Object.hasOwn(event,k)))fail('client-history-invalid-source-exclusion');
     if(!b.sourceExcluded){this.store.noteSourceExclusion(hour);b.sourceExcluded=true;}
     continue; // An idempotent coverage marker, not a counted query or a receipt in the IP projection.
    }
    const found=[...this.buffers].find(([,v])=>hasSegmentReceipt(v.receipts,event.id));if(found){if(found[0]!==hour){this.loss(found[0],found[0],'client-history-event-hour-conflict');this.loss(hour,hour,'client-history-event-hour-conflict');skipped++;}else duplicates++;continue;}
    const pattern=canonicalClientPattern(event.pattern,this.store.instance),key=clientPatternKey(pattern),prior=b.values.get(key),client=b.clients.get(pattern.client);
    if(prior&&JSON.stringify(prior.pattern)!==JSON.stringify(pattern))fail('client-history-pattern-conflict');
    if(!prior&&b.values.size>=L.patternsPerHour)fail('client-history-pattern-budget');if(!client&&b.clients.size>=L.clientsPerHour)fail('client-history-client-budget');
    const count=(prior?.count??0)+1;if(!Number.isSafeInteger(count)||!Number.isSafeInteger(b.queries+1))fail('client-history-count-budget');
    const row={pattern:prior?.pattern??pattern,count,firstMs:Math.min(prior?.firstMs??event.timestampMs,event.timestampMs),lastMs:Math.max(prior?.lastMs??event.timestampMs,event.timestampMs)},rowDelta=bytes(row)-(prior?bytes(prior):0),patternBytes=b.patternBytes+rowDelta+(!prior&&b.values.size?1:0);
    const recent=[...(client?.recent??[]),{id:event.id,timestampMs:event.timestampMs,patternKey:key}].sort(order).slice(0,8),recentDelta=bytes(recent)-bytes(client?.recent??[]),indexedBytes=b.indexedBytes+rowDelta+(!client?baseBytes:!prior&&client.patterns?1:0)+recentDelta;
    if(patternBytes>L.patternBytes||indexedBytes>L.payloadBytes)fail('client-history-pattern-or-byte-budget');
    let descriptorKey,descriptor;if(pattern.assignment){const {reason,...d}=pattern.assignment;descriptorKey=JSON.stringify([d.revision,d.segmentId]);descriptor=JSON.stringify(d);if(b.descriptors.has(descriptorKey)&&b.descriptors.get(descriptorKey)!==descriptor)fail('client-history-assignment-conflict');}
    const receipts=addSegmentReceipt(b.receipts,event.id).ranges;
    if(!b.dirty){this.store.beginHour(hour,b.sequence+1);b.dirty=true;}
    b.values.set(key,row);b.clients.set(pattern.client,{queries:(client?.queries??0)+1,patterns:(client?.patterns??0)+(prior?0:1),recent});if(descriptorKey)b.descriptors.set(descriptorKey,descriptor);b.patternBytes=patternBytes;b.indexedBytes=indexedBytes;b.receipts=receipts;b.queries++;accepted++;
   }catch(error){this.loss(hour,hour,code(error));skipped++;}
  }
  this.accepted+=accepted;this.duplicates+=duplicates;this.ignored+=ignored;this.skipped+=skipped;return {accepted,duplicates,ignored,skipped,durability:'worker-memory-pending',...this.stats()};
 }
 flushBuffer(hour,b){if(!b.dirty||b.incomplete)return false;try{this.store.writeHour(hour,b.sequence+1,{patterns:[...b.values.values()],recent:[...b.clients.values()].flatMap(c=>c.recent)},{receipts:b.receipts});b.sequence++;b.dirty=false;return true;}catch(error){this.loss(hour,hour,code(error));return false;}}
 flush(force=false){if(!this.retryLoss())fail(this.lastError);this.recent();const minute=Math.floor(this.now()/60000);if(!force&&this.lastMinute===minute)return {flushed:0,...this.stats()};this.lastMinute=minute;let flushed=0;for(const [h,b]of this.buffers)if(this.flushBuffer(h,b))flushed++;if(!this.retryLoss())fail(this.lastError);this.store.prune();return {flushed,durability:'sqlite-snapshots',...this.stats()};}
 assertReadable(from,to){if(this.lossRange&&this.lossRange.fromHour<to&&this.lossRange.toHour>=from)fail('client-history-incomplete-hour');for(const [h,b]of this.buffers)if(h>=from&&h<to){if(b.incomplete)fail('client-history-incomplete-hour');if(b.dirty)fail('client-history-pending');}}
 stats(){return {totalAccepted:this.accepted,totalDuplicates:this.duplicates,totalIgnored:this.ignored,totalSkipped:this.skipped,bufferedHours:this.buffers.size,dirtyHours:[...this.buffers.values()].filter(b=>b.dirty).length,incompleteHours:[...this.buffers.values()].filter(b=>b.incomplete).length,bufferedPatterns:[...this.buffers.values()].reduce((n,b)=>n+b.values.size,0),bufferedClients:[...this.buffers.values()].reduce((n,b)=>n+b.clients.size,0),errors:this.errors,lastError:this.lastError??null,lossRange:this.lossRange,lossPending:Boolean(this.unpersistedLoss)};}
 close(clean=false){try{this.flush(true);}finally{this.store.close({clean:clean&&!this.failed&&![...this.buffers.values()].some(b=>b.dirty)});}}
}
