import { upgradeSegmentHistorySchema } from './segment-history-schema.js';
import { normalizeSegmentReceipts,segmentReceiptCount,segmentReceiptsContain } from './segment-history-receipts.js';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { canonicalSegmentHour,SEGMENT_HISTORY_LIMITS as L,SEGMENT_HOUR as H,segmentHistoryFail as fail } from './segment-history-data.js';
const APP=0x41545348;
const hash=payload=>crypto.createHash('sha256').update(payload).digest('hex');
// Own optional projection schema. Constructed only in the worker; no M0 migration.
export class SegmentHistoryStore {
 constructor(file,instance,{now=Date.now,runId=crypto.randomUUID(),storageHealth=null}={}){
  if(typeof instance!=='string'||!instance.trim()||instance.length>128||/[\p{Cc}\p{Cf}]/u.test(instance)||typeof runId!=='string'||!runId||runId.length>128)fail('segment-history-invalid-instance');
  Object.assign(this,{instance,now,runId,storageHealth});storageHealth?.assertWritable();this.db=new DatabaseSync(file);
  try{
   const version=this.db.prepare('PRAGMA user_version').get().user_version,app=this.db.prepare('PRAGMA application_id').get().application_id;
   if(version===0){
    if(this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n||app!==0)fail('segment-history-schema');
    this.db.exec('PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;BEGIN IMMEDIATE');
    try{
     this.db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,observing_since INTEGER NOT NULL,owner TEXT NOT NULL,last_flush INTEGER NOT NULL,closed_at INTEGER,uncertain_from INTEGER,uncertain_to INTEGER,ticket_next INTEGER NOT NULL DEFAULT 1 CHECK(ticket_next>=1 AND ticket_next<=9007199254740991));'+
      'CREATE TABLE hours(hour INTEGER PRIMARY KEY,sequence INTEGER NOT NULL DEFAULT 0,payload TEXT,bytes INTEGER NOT NULL DEFAULT 0,hash TEXT,pending INTEGER NOT NULL DEFAULT 0,gap INTEGER NOT NULL DEFAULT 0,incomplete INTEGER NOT NULL DEFAULT 0,receipts TEXT CHECK(receipts IS NULL OR octet_length(receipts)<=65536));'+
      'CREATE TABLE first_seen(segment TEXT NOT NULL,country TEXT NOT NULL,first_hour INTEGER NOT NULL,last_hour INTEGER NOT NULL,PRIMARY KEY(segment,country));'+
      'PRAGMA application_id='+APP+';PRAGMA user_version=3;');
     this.db.prepare('INSERT INTO state VALUES(1,?,?,?,?,NULL,NULL,NULL,1)').run(instance,now(),runId,now());this.db.exec('COMMIT');storageHealth?.invalidate?.();
    }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
   }else if(![1,2,3].includes(version)||app!==APP)fail('segment-history-schema');
   upgradeSegmentHistorySchema(this.db,instance);
   if(this.state().instance!==instance)fail('segment-history-instance');
   if(this.db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')fail('segment-history-journal');
   this.db.exec('PRAGMA busy_timeout=0;PRAGMA synchronous=FULL;PRAGMA journal_size_limit=0');
   const pageSize=this.db.prepare('PRAGMA page_size').get().page_size;
   this.db.exec('PRAGMA max_page_count='+Math.floor(L.databaseBytes/pageSize));
   if(this.db.prepare('PRAGMA page_count').get().page_count*pageSize>L.databaseBytes||this.db.prepare('SELECT count(*) n FROM hours').get().n>L.hours||this.db.prepare('SELECT count(*) n FROM first_seen').get().n>L.firstSeen)fail('segment-history-database-budget');
   this.transaction(()=>{
    const state=this.state(),hour=Math.floor(now()/H);
    if(state.owner!==runId){
     const from=Math.max(hour-168,Math.min(hour,Math.floor((state.closed_at??(state.last_flush-120000))/H)));
     this.db.prepare('UPDATE state SET uncertain_from=?,uncertain_to=? WHERE id=1').run(Math.min(state.uncertain_from??from,from),Math.max(state.uncertain_to??hour,hour));
     this.db.exec('UPDATE hours SET gap=1,incomplete=1,pending=0 WHERE pending=1');
    }
    this.db.prepare('UPDATE state SET owner=?,last_flush=?,closed_at=NULL WHERE id=1').run(runId,now());
   },false);
  }catch(error){this.db.close();throw error;}
 }
 state(){return this.db.prepare('SELECT * FROM state WHERE id=1').get();}
 // Tickets identify projection admissions, never ledger rows or devices. Lost reservation ACKs burn a block.
 reserveTickets(){return this.transaction(()=>{
  const first=this.state().ticket_next,last=first+65535;
  if(!Number.isSafeInteger(first)||first<1||!Number.isSafeInteger(last)||last>=Number.MAX_SAFE_INTEGER)fail('segment-history-ticket-exhausted');
  this.db.prepare('UPDATE state SET ticket_next=? WHERE id=1').run(last+1);return {first,last};
 });}
 transaction(action,fence=true){
  this.storageHealth?.assertWritable();this.db.exec('BEGIN IMMEDIATE');
  try{if(fence&&this.state().owner!==this.runId)fail('segment-history-stale-writer');const result=action();this.db.exec('COMMIT');this.storageHealth?.invalidate?.();return result;}
  catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 hour(value){const current=Math.floor(this.now()/H);if(!Number.isSafeInteger(value)||value<0||value<current-168||value>current)fail('segment-history-hour-range');return value;}
 ensureHour(hour){
  this.db.prepare('DELETE FROM hours WHERE hour IN(SELECT hour FROM hours WHERE hour<? ORDER BY hour LIMIT 32)').run(Math.floor(this.now()/H)-168);
  if(!this.db.prepare('SELECT 1 FROM hours WHERE hour=?').get(hour)&&this.db.prepare('SELECT count(*) n FROM hours').get().n>=L.hours)fail('segment-history-hour-budget');
  this.db.prepare('INSERT OR IGNORE INTO hours(hour) VALUES(?)').run(hour);
 }
 beginHour(hour,sequence){this.hour(hour);if(!Number.isSafeInteger(sequence)||sequence<1)fail('segment-history-sequence');return this.transaction(()=>{this.ensureHour(hour);const old=this.db.prepare('SELECT sequence FROM hours WHERE hour=?').get(hour);if(sequence===old.sequence)return {duplicate:true};if(sequence!==old.sequence+1)fail('segment-history-sequence');this.db.prepare('UPDATE hours SET pending=1 WHERE hour=?').run(hour);this.db.prepare('UPDATE state SET last_flush=? WHERE id=1').run(this.now());return {duplicate:false};});}
 markGap(hour,{incomplete=false}={}){this.hour(hour);return this.transaction(()=>{this.ensureHour(hour);this.db.prepare('UPDATE hours SET gap=1,pending=0,incomplete=max(incomplete,?) WHERE hour=?').run(incomplete?1:0,hour);});}
 noteLoss(from,to){const current=Math.floor(this.now()/H);if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>to)fail('segment-history-invalid-loss');from=Math.max(current-168,from);to=Math.min(current,to);if(from>to)return;return this.transaction(()=>{this.ensureHour(from);if(to!==from)this.ensureHour(to);this.db.prepare('UPDATE hours SET gap=1,pending=0,incomplete=1 WHERE hour>=? AND hour<=?').run(from,to);const state=this.state();this.db.prepare('UPDATE state SET uncertain_from=?,uncertain_to=? WHERE id=1').run(Math.min(state.uncertain_from??from,from),Math.max(state.uncertain_to??to,to));});}
 decode(row){
  if(row.payload===null)return null;
  try{if(Buffer.byteLength(row.payload)!==row.bytes||hash(row.payload+(row.receipts===null?'':'\n'+row.receipts))!==row.hash)fail('segment-history-corrupt');const data=canonicalSegmentHour(JSON.parse(row.payload),this.instance);if(data.payload!==row.payload)fail('segment-history-corrupt');if(row.receipts!==null&&segmentReceiptCount(normalizeSegmentReceipts(JSON.parse(row.receipts)))!==data.queries)fail('segment-history-corrupt');return data;}
  catch{fail('segment-history-corrupt');}
 }
 writeHour(hour,sequence,rows,{receipts}={}){
  this.hour(hour);if(!Number.isSafeInteger(sequence)||sequence<1)fail('segment-history-sequence');
  const data=canonicalSegmentHour(rows,this.instance),ranges=receipts===undefined?null:normalizeSegmentReceipts(receipts),receiptText=ranges===null?null:JSON.stringify(ranges);
  if(ranges!==null&&segmentReceiptCount(ranges)!==data.queries)fail('segment-history-receipt-count');
  const digest=hash(data.payload+(receiptText===null?'':'\n'+receiptText));
  return this.transaction(()=>{
   this.ensureHour(hour);const old=this.db.prepare('SELECT * FROM hours WHERE hour=?').get(hour),previous=this.decode(old);
   if(sequence===old.sequence){if(digest!==old.hash)fail('segment-history-sequence-conflict');return {duplicate:true,sequence};}
   if(sequence!==old.sequence+1)fail('segment-history-sequence');if(!old.pending)fail('segment-history-not-pending');
   if(old.receipts!==null&&(ranges===null||!segmentReceiptsContain(ranges,normalizeSegmentReceipts(JSON.parse(old.receipts)))))fail('segment-history-receipt-regression');
   if(old.receipts===null&&previous?.queries&&ranges!==null)fail('segment-history-untracked-hour');
   const next=new Map(data.rows.map(row=>[row.key,row.count]));for(const row of previous?.rows??[])if((next.get(row.key)??0)<row.count)fail('segment-history-count-regression');
   let firstSeenCount=this.db.prepare('SELECT count(*) n FROM first_seen').get().n;
   for(const row of data.rows){
    const p=row.pattern;if(p.assignment.status!=='assigned'||p.filteringKnown!==true||p.network.filtered)continue;
    const codes=new Set(p.network.destinations.filter(d=>d.countryCode&&d.geoSource).map(d=>d.countryCode));
    for(const code of codes){
     const existing=this.db.prepare('SELECT 1 FROM first_seen WHERE segment=? AND country=?').get(p.assignment.segmentId,code);
     if(!existing&&++firstSeenCount>L.firstSeen)fail('segment-history-first-seen-budget');
     this.db.prepare('INSERT INTO first_seen VALUES(?,?,?,?) ON CONFLICT(segment,country) DO UPDATE SET first_hour=min(first_hour,excluded.first_hour),last_hour=max(last_hour,excluded.last_hour)').run(p.assignment.segmentId,code,hour,hour);
    }
   }
   this.db.prepare('UPDATE hours SET sequence=?,payload=?,bytes=?,hash=?,receipts=?,pending=0 WHERE hour=?').run(sequence,data.payload,data.bytes,digest,receiptText,hour);
   if(ranges?.length){const next=ranges.at(-1)[1]+1;if(!Number.isSafeInteger(next))fail('segment-history-ticket-exhausted');this.db.prepare('UPDATE state SET ticket_next=max(ticket_next,?) WHERE id=1').run(next);}
   this.db.prepare('UPDATE state SET last_flush=? WHERE id=1').run(this.now());return {duplicate:false,sequence,queries:data.queries};
  });
 }
 readHours(from,to,{maxBytes=L.readBytes}={}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>L.readBytes)fail('segment-history-read-budget');
  const current=Math.floor(this.now()/H);if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<current-168||from<0||to>current+1||from>=to||to-from>L.hours)fail('segment-history-read-range');
  let state,rows,readBytes=0;this.db.exec('BEGIN');
  try{
   state=this.state();const stats=this.db.prepare('SELECT coalesce(sum(coalesce(octet_length(payload),0)+coalesce(octet_length(receipts),0)),0) bytes,max(pending) pending,max(incomplete) incomplete FROM hours WHERE hour>=? AND hour<?').get(from,to);
   if(stats.bytes>maxBytes)fail('segment-history-read-budget');readBytes=stats.bytes;if(stats.pending)fail('segment-history-pending');if(stats.incomplete)fail('segment-history-incomplete-hour');
   rows=this.db.prepare('SELECT * FROM hours WHERE hour>=? AND hour<? ORDER BY hour').all(from,to);this.db.exec('COMMIT');
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
  // Parsing/validation happens after releasing the read transaction.
  const decoded=rows.map(row=>({hour:row.hour,sequence:row.sequence,gap:Boolean(row.gap),receiptsTracked:row.receipts!==null,rows:this.decode(row)?.rows.map(({key,...item})=>item)??[]}));
  const result={fromHour:from,toHour:to,observingSince:state.observing_since,coverage:rows.some(r=>r.gap)||state.uncertain_from!==null&&state.uncertain_from<to&&state.uncertain_to>=from?'gapped':'partial',missingHours:to-from-rows.length,readBytes,upstreamComplete:false,hours:decoded};
  if(Buffer.byteLength(JSON.stringify(result))>L.readBytes)fail('segment-history-result-budget');return result;
 }
 loadHour(hour){this.hour(hour);const row=this.db.prepare('SELECT * FROM hours WHERE hour=?').get(hour);if(!row)return {hour,sequence:0,rows:[],receipts:[],pending:false,incomplete:false,gap:false};const data=this.decode(row);return {hour,sequence:row.sequence,rows:data?.rows.map(({key,...item})=>item)??[],receipts:row.receipts===null?null:normalizeSegmentReceipts(JSON.parse(row.receipts)),pending:Boolean(row.pending),incomplete:Boolean(row.incomplete),gap:Boolean(row.gap)};}
 firstSeen(segment,country){this.firstSeenStatement??=this.db.prepare('SELECT first_hour firstHour,last_hour lastHour FROM first_seen WHERE segment=? AND country=?');return this.firstSeenStatement.get(segment,country)??null;}
 prune(limit=32){if(!Number.isInteger(limit)||limit<1||limit>32)fail('segment-history-prune-budget');return this.transaction(()=>this.db.prepare('DELETE FROM hours WHERE hour IN(SELECT hour FROM hours WHERE hour<? ORDER BY hour LIMIT ?)').run(Math.floor(this.now()/H)-168,limit).changes);}
 close({clean=true}={}){if(!this.db)return;try{if(clean)this.transaction(()=>this.db.prepare('UPDATE state SET closed_at=? WHERE id=1').run(this.now()));}finally{this.db.close();this.db=null;}}
}
