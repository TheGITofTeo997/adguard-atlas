import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { validateNetworkPattern, encodeNetworkPattern } from './network-history-data.js';
export const NETWORK_HISTORY_FILE='network-history.sqlite';
export const NETWORK_HOUR=3_600_000;
export const NETWORK_APP_ID=0x41544e48;
export const NETWORK_LIMITS=Object.freeze({patterns:8192,references:65536,keyBytes:8*1024**2,payloadBytes:16384,
 hourPatterns:2048,writeBytes:2*1024**2,databaseBytes:32*1024**2,activeBytes:68*1024**2,durationMs:50,
 readReferences:65536,readPatterns:2048,readBytes:2*1024**2,outputBytes:2*1024**2});
export class NetworkHistoryError extends Error{constructor(code,cause){super(code,{cause});this.code=code;}}
export const networkFail=code=>{throw new NetworkHistoryError(code);};
export const networkDigest=text=>createHash('sha256').update(text).digest('hex');
export function networkLimits(overrides={}){
 if(!overrides||typeof overrides!=='object'||Object.keys(overrides).some(k=>!Object.hasOwn(NETWORK_LIMITS,k)))throw TypeError('Invalid network limits');
 const limits={...NETWORK_LIMITS,...overrides};
 for(const [key,value]of Object.entries(limits))if(!Number.isSafeInteger(value)||value<1||value>NETWORK_LIMITS[key])throw TypeError('Invalid network limit');
 return Object.freeze(limits);
}
const bytes=file=>{try{return fs.statSync(file).size;}catch(error){if(error.code==='ENOENT')return 0;throw error;}};
export function checkNetworkSchema(db,instance){
 if(db.prepare('PRAGMA user_version').get().user_version!==1||db.prepare('PRAGMA application_id').get().application_id!==NETWORK_APP_ID)networkFail('network-history-schema');
 const state=db.prepare('SELECT * FROM state WHERE id=1').get();
 if(!state||state.instance!==instance)networkFail('network-history-instance');
 for(const key of ['observing_since','last_flush','patterns','refs','key_bytes'])if(!Number.isSafeInteger(state[key])||state[key]<0)networkFail('network-history-data');
 if(typeof state.run_id!=='string'||!state.run_id||state.run_id.length>64||state.closed_at!==null&&(!Number.isSafeInteger(state.closed_at)||state.closed_at<0))networkFail('network-history-data');
 if((state.uncertain_from===null)!==(state.uncertain_to===null)||state.uncertain_from!==null&&(!Number.isSafeInteger(state.uncertain_from)||!Number.isSafeInteger(state.uncertain_to)||state.uncertain_from<0||state.uncertain_to<state.uncertain_from))networkFail('network-history-data');
 return state;
}
// Low-level snapshot store only. No imports from the M0 collector or DNS client.
// Caller owns volatile admissions and submits complete absolute hourly counts.
export class NetworkHistoryStore{
 constructor(file,{instance,now=Date.now,clock=()=>performance.now(),storageHealth=null,limits={}}={}){
  if(typeof instance!=='string'||!instance||instance.length>128||/[\u0000-\u001f\u007f]/.test(instance))throw TypeError('Invalid network instance');
  Object.assign(this,{file,instance,now,clock,storageHealth,limits:networkLimits(limits)});this.runId=randomUUID();this.closed=false;
  this.checkStorage();this.db=new DatabaseSync(file);
  try{
   const version=this.db.prepare('PRAGMA user_version').get().user_version;
   if(version===0){
    if(this.db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get())networkFail('network-history-schema');
    this.db.exec('PRAGMA busy_timeout=0;PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL;BEGIN IMMEDIATE');
    this.db.exec(`CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,observing_since INTEGER NOT NULL,
     last_flush INTEGER NOT NULL,closed_at INTEGER,run_id TEXT NOT NULL,patterns INTEGER NOT NULL,refs INTEGER NOT NULL,key_bytes INTEGER NOT NULL,uncertain_from INTEGER,uncertain_to INTEGER);
     CREATE TABLE hours(hour INTEGER PRIMARY KEY,pending INTEGER NOT NULL,incomplete INTEGER NOT NULL,gap INTEGER NOT NULL,skipped INTEGER NOT NULL,captured_at INTEGER);
     CREATE TABLE patterns(id TEXT PRIMARY KEY,key TEXT NOT NULL CHECK(octet_length(key)<=16384),refs INTEGER NOT NULL CHECK(refs>=0));
     CREATE INDEX pattern_refs ON patterns(refs,id);
     CREATE TABLE hour_counts(hour INTEGER NOT NULL REFERENCES hours(hour),pattern TEXT NOT NULL REFERENCES patterns(id),hits INTEGER NOT NULL CHECK(hits>0),PRIMARY KEY(hour,pattern));
     CREATE INDEX counts_pattern ON hour_counts(pattern);
     PRAGMA application_id=${NETWORK_APP_ID};PRAGMA user_version=1;`);
    this.db.prepare('INSERT INTO state VALUES(1,?,?,?,NULL,?,0,0,0,NULL,NULL)').run(instance,now(),now(),this.runId);this.db.exec('COMMIT');
   }
   checkNetworkSchema(this.db,instance);
   const journal=this.db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode;
   if(journal!=='delete')networkFail('network-history-journal-mode');
   this.db.exec('PRAGMA busy_timeout=0;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON;PRAGMA journal_size_limit=0');
   const pages=Math.floor(this.limits.databaseBytes/this.db.prepare('PRAGMA page_size').get().page_size);
   if(this.db.prepare('PRAGMA max_page_count='+pages).get().max_page_count>pages)networkFail('network-history-database-budget');
   this.validateTotals();
   this.transaction(()=>{
    const state=checkNetworkSchema(this.db,instance),hour=Math.floor(now()/NETWORK_HOUR);
    const start=state.closed_at===null?Math.floor((state.last_flush-120000)/NETWORK_HOUR):Math.floor(state.closed_at/NETWORK_HOUR);
    let uncertainFrom=state.uncertain_from,uncertainTo=state.uncertain_to;
    if(state.run_id!==this.runId&&(state.closed_at===null||now()>state.closed_at)){
     const first=Math.max(hour-168,Math.min(hour,start));
     uncertainFrom=Math.max(hour-168,Math.min(first,uncertainFrom??first));uncertainTo=Math.max(hour,uncertainTo??hour);
     this.db.prepare('UPDATE hours SET gap=1 WHERE hour>=? AND hour<=?').run(first,hour);
    }
    this.db.prepare('UPDATE hours SET gap=1,pending=0 WHERE pending=1').run();
    this.db.prepare('UPDATE state SET run_id=?,closed_at=NULL,last_flush=?,uncertain_from=?,uncertain_to=? WHERE id=1').run(this.runId,now(),uncertainFrom,uncertainTo);
   },false);
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');this.db.close();throw error;}
 }
 checkStorage(maintenance=false){
  const sample=this.storageHealth?.sample();
  if(sample&&(maintenance?sample.freeBytes!==null&&sample.freeBytes<sample.minFreeBytes:sample.state!=='healthy'))networkFail('network-history-storage-pressure');
 }
 validateTotals(){
  const state=checkNetworkSchema(this.db,this.instance);
  const patterns=this.db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes,coalesce(sum(refs),0) refs FROM (SELECT octet_length(key) bytes,refs FROM patterns LIMIT ?)').get(this.limits.patterns+1);
  const headers=this.db.prepare('SELECT * FROM hours LIMIT 171').all();
  if(headers.length>170||headers.some(h=>!Number.isSafeInteger(h.hour)||h.hour<0||![h.pending,h.incomplete,h.gap].every(v=>v===0||v===1)||!Number.isSafeInteger(h.skipped)||h.skipped<0))networkFail('network-history-data');
  for(const key of ['observing_since','last_flush','patterns','refs','key_bytes'])if(!Number.isSafeInteger(state[key])||state[key]<0)networkFail('network-history-data');
  const refs=this.db.prepare('SELECT count(*) n FROM (SELECT 1 FROM hour_counts LIMIT ?)').get(this.limits.references+1).n;
  if(patterns.n>this.limits.patterns||patterns.bytes>this.limits.keyBytes||refs>this.limits.references||patterns.n!==state.patterns||patterns.bytes!==state.key_bytes||refs!==state.refs||patterns.refs!==refs)networkFail('network-history-data-budget');
 }
 fence(){if(checkNetworkSchema(this.db,this.instance).run_id!==this.runId)networkFail('network-history-writer-replaced');}
 transaction(operation,fenced=true){
  try{this.db.exec('BEGIN IMMEDIATE');if(fenced)this.fence();const result=operation();this.db.exec('COMMIT');this.storageHealth?.invalidate?.();return result;}
  catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 validHour(hour){
  const current=Math.floor(this.now()/NETWORK_HOUR);
  if(!Number.isSafeInteger(hour)||hour<0||hour<current-168||hour>current)networkFail('network-history-window');
 }
 markPending(hour){
  this.validHour(hour);this.checkStorage();
  this.transaction(()=>{
   if(!this.db.prepare('SELECT 1 FROM hours WHERE hour=?').get(hour)&&this.db.prepare('SELECT count(*) n FROM hours').get().n>=170)networkFail('network-history-retention-required');
   this.db.prepare('INSERT INTO hours VALUES(?,1,0,0,0,NULL) ON CONFLICT(hour) DO UPDATE SET pending=1').run(hour);
  });
 }
 activeBytes(){return bytes(this.file)+bytes(this.file+'-journal')+bytes(this.file+'-wal')+bytes(this.file+'-shm');}
 writeHour(hour,entries,{incomplete=false,skipped=0}={}){
  this.markPending(hour);
  const started=this.clock();const check=(sampleActive=true)=>{
   if(this.clock()-started>this.limits.durationMs)networkFail('network-history-time-budget');
   if(sampleActive&&this.activeBytes()>this.limits.activeBytes)networkFail('network-history-active-budget');
  };
  if(!Array.isArray(entries)||entries.length>this.limits.hourPatterns||typeof incomplete!=='boolean'||!Number.isSafeInteger(skipped)||skipped<0)networkFail('network-history-write-budget');
  // No SQLite writes during prevalidation: sample active files at its boundaries,
  // keeping per-pattern time checks and per-32-row checks inside the transaction.
  check();
  let inputBytes=0,queries=0;const items=[],seen=new Set();
  for(const {pattern,count}of entries){
   validateNetworkPattern(pattern);
   if(pattern.instance!==this.instance||!Number.isSafeInteger(count)||count<1)networkFail('network-history-data');
   const key=encodeNetworkPattern(pattern),size=Buffer.byteLength(key),id=networkDigest(key);
   if(size>this.limits.payloadBytes||seen.has(id))networkFail('network-history-write-budget');
   seen.add(id);inputBytes+=size;queries+=count;if(!Number.isSafeInteger(queries)||inputBytes>this.limits.writeBytes)networkFail('network-history-write-budget');
   items.push({id,key,size,count});check(false);
  }
  check();
  return this.transaction(()=>{
   const state=checkNetworkSchema(this.db,this.instance),old=this.db.prepare('SELECT pattern FROM hour_counts WHERE hour=? LIMIT ?').all(hour,this.limits.hourPatterns+1);
   if(old.length>this.limits.hourPatterns)networkFail('network-history-data-budget');
   let patterns=state.patterns,keyBytes=state.key_bytes,refs=state.refs-old.length+items.length;
   if(refs>this.limits.references)networkFail('network-history-reference-budget');
   const unlink=this.db.prepare('UPDATE patterns SET refs=refs-1 WHERE id=?');
   this.db.prepare('DELETE FROM hour_counts WHERE hour=?').run(hour);
   const retire=this.db.prepare('DELETE FROM patterns WHERE id=? AND refs=0 RETURNING octet_length(key) bytes');
   for(const [index,row]of old.entries()){
    unlink.run(row.pattern);
    if(!seen.has(row.pattern)){const removed=retire.get(row.pattern);if(removed){patterns--;keyBytes-=removed.bytes;}}
    if(index%32===0)check();
   }
   const insert=this.db.prepare('INSERT OR IGNORE INTO patterns VALUES(?,?,0)'),find=this.db.prepare('SELECT key FROM patterns WHERE id=?'),
    link=this.db.prepare('UPDATE patterns SET refs=refs+1 WHERE id=?'),write=this.db.prepare('INSERT INTO hour_counts VALUES(?,?,?)');
   for(const [index,item]of items.entries()){
    if(insert.run(item.id,item.key).changes){patterns++;keyBytes+=item.size;}
    else if(find.get(item.id)?.key!==item.key)networkFail('network-history-pattern-collision');
    if(patterns>this.limits.patterns||keyBytes>this.limits.keyBytes)networkFail('network-history-pattern-budget');
    link.run(item.id);write.run(hour,item.id,item.count);if(index%32===0)check();
   }
   check();this.db.prepare('UPDATE hours SET pending=0,incomplete=max(incomplete,?),skipped=max(skipped,?),captured_at=? WHERE hour=?').run(Number(incomplete),skipped,this.now(),hour);
   this.db.prepare('UPDATE state SET patterns=?,refs=?,key_bytes=?,last_flush=? WHERE id=1').run(patterns,refs,keyBytes,this.now());
   return {hour,patterns:items.length,queries,capturedAt:this.now()};
  });
 }
 noteGap(from,to){
  const current=Math.floor(this.now()/NETWORK_HOUR);if(to<current-168)return;from=Math.max(current-168,Math.min(current,from));to=Math.min(current,Math.max(from,to));
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to))networkFail('network-history-window');
  this.checkStorage();this.transaction(()=>{
   this.db.prepare('UPDATE state SET uncertain_from=min(coalesce(uncertain_from,?),?),uncertain_to=max(coalesce(uncertain_to,?),?) WHERE id=1').run(from,from,to,to);
   this.db.prepare('UPDATE hours SET gap=1 WHERE hour>=? AND hour<=?').run(from,to);
  });
 }
 markIncomplete(hour,skipped=0){
  this.markPending(hour);this.transaction(()=>this.db.prepare('UPDATE hours SET pending=0,incomplete=1,skipped=max(skipped,?),captured_at=? WHERE hour=?').run(skipped,this.now(),hour));
 }
 prune({maxReferences=64,maxPatterns=64}={}){
  if(!Number.isInteger(maxReferences)||maxReferences<1||maxReferences>256||!Number.isInteger(maxPatterns)||maxPatterns<1||maxPatterns>256)throw TypeError('Invalid retention batch');
  this.checkStorage(true);const cutoff=Math.floor(this.now()/NETWORK_HOUR)-168,started=this.clock();
  return this.transaction(()=>{
   const rows=this.db.prepare('SELECT hour,pattern FROM hour_counts WHERE hour<? ORDER BY hour,pattern LIMIT ?').all(cutoff,maxReferences);
   const remove=this.db.prepare('DELETE FROM hour_counts WHERE hour=? AND pattern=?'),unlink=this.db.prepare('UPDATE patterns SET refs=refs-1 WHERE id=?');
   for(const [index,row]of rows.entries()){remove.run(row.hour,row.pattern);unlink.run(row.pattern);if(index%32===0&&this.clock()-started>this.limits.durationMs)networkFail('network-history-time-budget');}
   const orphans=this.db.prepare('SELECT id,octet_length(key) bytes FROM patterns WHERE refs=0 ORDER BY id LIMIT ?').all(maxPatterns);
   const drop=this.db.prepare('DELETE FROM patterns WHERE id=? AND refs=0');let reclaimed=0;
   for(const [index,row]of orphans.entries()){drop.run(row.id);reclaimed+=row.bytes;if(index%32===0&&this.clock()-started>this.limits.durationMs)networkFail('network-history-time-budget');}
   this.db.prepare('DELETE FROM hours WHERE hour IN (SELECT hour FROM hours WHERE hour<? AND NOT EXISTS(SELECT 1 FROM hour_counts WHERE hour=hours.hour) LIMIT 170)').run(cutoff);
   this.db.prepare('UPDATE state SET patterns=patterns-?,refs=refs-?,key_bytes=key_bytes-? WHERE id=1').run(orphans.length,rows.length,reclaimed);
   if(this.clock()-started>this.limits.durationMs)networkFail('network-history-time-budget');
   return {references:rows.length,patterns:orphans.length};
  });
 }
 close({clean=false}={}){
  if(this.closed)return;
  try{if(clean){this.checkStorage();this.transaction(()=>{
   if(this.db.prepare('SELECT 1 FROM hours WHERE pending=1 LIMIT 1').get())networkFail('network-history-pending-write');
   this.db.prepare('UPDATE state SET closed_at=? WHERE id=1').run(this.now());
  });}}finally{this.db.close();this.closed=true;}
 }
}
export function openNetworkHistory(file,options={}){
 if(options.enabled!==true||options.geographyEnabled!==true||options.mode!=='continuous')return null;
 return new NetworkHistoryStore(file,options);
}
