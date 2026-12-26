import {createHash,randomUUID} from 'node:crypto';
import {normalizeSecurityVolumeScope,securityVolumeContext} from './security-volume.js';
import {updateBehaviorProfile} from './security-behavior.js';

const MAX_SCOPES=8, MAX_BYTES=4096, DAY=86400000;
const digest=text=>createHash('sha256').update(text).digest('hex');
const fail=reason=>{
 const code='security-core-profile-'+reason;
 throw Object.assign(Error(code),{code});
};
const token=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<8.64e15;
const slotFor=at=>{
 const date=new Date(at);
 return date.getUTCHours()+([0,6].includes(date.getUTCDay())?24:0);
};
const identity=(key,slot,epoch)=>JSON.stringify([key,slot,epoch]);

// Optional extension inside the existing quota, writer fence and rollback journal.
// Enrollment is explicit. No history scans, eviction of selected clients or raw DNS names.
export class BehaviorRegistry {
 constructor(store,version,enabled){
  this.store=store;
  this.enabled=enabled===true;
  this.installed=version===2||this.enabled;
  this.keys=new Set();
  this.failures=new Set();
  const {db}=store;
  if(version<2){
   if(!this.enabled)return;
   db.exec(`CREATE TABLE behavior_scopes(
    key TEXT PRIMARY KEY CHECK(length(key)=64),
    revision TEXT NOT NULL CHECK(length(revision)=64),
    since_ms INTEGER NOT NULL, last_ms INTEGER, epoch INTEGER NOT NULL
   ) WITHOUT ROWID;
   CREATE TABLE behavior_slots(
    key TEXT NOT NULL REFERENCES behavior_scopes(key) ON DELETE CASCADE,
    slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 47), epoch INTEGER NOT NULL,
    updated INTEGER NOT NULL, payload TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 4096),
    hash TEXT NOT NULL CHECK(length(hash)=64), PRIMARY KEY(key,slot)
   ) WITHOUT ROWID;
   CREATE INDEX behavior_age ON behavior_slots(updated,key,slot);
   PRAGMA user_version=2;`);
  }
  for(const [table,columns] of [['behavior_scopes','key,revision,since_ms,last_ms,epoch'],
      ['behavior_slots','key,slot,epoch,updated,payload,bytes,hash']]){
   if(db.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name).join(',')!==columns)
    fail('schema');
  }
  const rows=db.prepare('SELECT * FROM behavior_scopes LIMIT 9').all();
  if(rows.length>MAX_SCOPES)fail('capacity');
  for(const row of rows){
   this.validate(row);
   if(this.enabled)this.keys.add(row.key);
  }
 }
 validate(row){
  if(!token(row.key)||!token(row.revision)||!time(row.since_ms)||row.since_ms%this.store.width
   ||!Number.isSafeInteger(row.epoch)||row.epoch<1
   ||row.last_ms!==null&&(!time(row.last_ms)||row.last_ms%this.store.width||row.last_ms<row.since_ms))fail('corrupt');
 }
 key(scope){
  if(!this.enabled)fail('disabled');
  const s=normalizeSecurityVolumeScope(this.store.instance,scope);
  return digest(JSON.stringify([this.store.instance,s.kind,s.id,s.revision??null]));
 }
 row(key){
  const row=this.store.db.prepare('SELECT * FROM behavior_scopes WHERE key=?').get(key);
  if(row)this.validate(row);
  return row;
 }
 read(key,slot,epoch,scope){
  const row=this.store.db.prepare(`SELECT epoch,updated,bytes,hash,octet_length(payload) actual_bytes,
   CASE WHEN octet_length(payload)<=? THEN payload END payload FROM behavior_slots WHERE key=? AND slot=?`).get(MAX_BYTES,key,slot);
  if(!row||row.epoch!==epoch||row.updated<this.store.now()-28*DAY)return null;
  const value=this.store.decodeValue(row,identity(key,slot,epoch));
  if(value?.epoch!==epoch||value.version!==1||value.volume?.lastMs!==row.updated
    ||slotFor(row.updated-this.store.width)!==slot)fail('corrupt');
  // Context is derived from the caller's validated scope. Keep literal client IDs out of profile payloads.
  value.volume.context=securityVolumeContext({
   instance:this.store.instance,scope,fromMs:row.updated-this.store.width,toMs:row.updated,
   queries:value.volume.lastQueries,blocked:null,nxdomain:null,coverage:'observed',collector:'ready',
   acquisition:'live',closed:true
  },{bucketMinutes:this.store.bucketMinutes});
  return value;
 }
 inspect(scope,from){
  const key=this.key(scope),s=this.store.state();
  this.store.range(from);
  if(s.owner!==this.store.owner)fail('stale-writer');
  const row=this.row(key),slot=slotFor(from);
  const value=row?.epoch===s.epoch?this.read(key,slot,s.epoch,scope):null;
  return {degraded:this.failures.has(key),registered:Boolean(row),revision:row?.revision??null,sinceMs:row?.since_ms??null,
   lastMs:row?.epoch===s.epoch?row.last_ms:null,epoch:s.epoch,slot,profile:value,completeTraffic:false};
 }
 configure(scope,action,revision){
  const key=this.key(scope),store=this.store;
  if(!['enroll','reset','remove'].includes(action))fail('action');
  const result=store.transaction(()=>{
   const row=this.row(key),epoch=store.state().epoch;
   if(action==='enroll'){
    if(revision!==null||row)fail('conflict');
    if(store.db.prepare('SELECT count(*) n FROM (SELECT 1 FROM behavior_scopes LIMIT 9)').get().n>=MAX_SCOPES)fail('capacity');
   }else{
    if(!row||!token(revision)||row.revision!==revision)fail('conflict');
    store.db.prepare('DELETE FROM behavior_slots WHERE key=?').run(key);
    store.db.prepare('DELETE FROM behavior_scopes WHERE key=?').run(key);
   }
   if(action==='remove')return {registered:false,revision:null};
   const next=digest(randomUUID()),sinceMs=Math.ceil(store.now()/store.width)*store.width;
   store.db.prepare('INSERT INTO behavior_scopes VALUES(?,?,?,NULL,?)').run(key,next,sinceMs,epoch);
   return {registered:true,revision:next,sinceMs,epoch};
  });
  this.failures.delete(key);
  if(result.registered)this.keys.add(key);
  else this.keys.delete(key);
  return result;
 }
 learn(record,epoch,rule){
  const {bucket}=record,key=this.key(bucket.scope);
  if(!this.keys.has(key))return {trained:false,reason:'unselected'};
  const store=this.store,slot=slotFor(bucket.fromMs);
  if(!store.db.isTransaction)fail('transaction-required');
  store.db.exec('SAVEPOINT behavior_learning');
  try{
   const result=this.learnInside(record,epoch,rule,key,slot);
   store.db.exec('RELEASE behavior_learning');
   this.failures.delete(key);
   return result;
  }catch(error){
   // A SQLite transaction-wide rollback (e.g. FULL) must also abort Core.
   if(!store.db.isTransaction)throw error;
   store.db.exec('ROLLBACK TO behavior_learning; RELEASE behavior_learning');
   this.failures.add(key);
   return {trained:false,reason:'profile-unavailable'};
  }
 }
 learnInside(record,epoch,rule,key,slot){
   const store=this.store,{bucket}=record;
   const s=store.state(),row=this.row(key);
   if(!row||s.epoch!==epoch)fail('conflict');
   if(bucket.fromMs<row.since_ms)return {trained:false,reason:'before-enrollment'};
   if(row.epoch===epoch&&row.last_ms!==null&&row.last_ms>=bucket.toMs)return {trained:false,reason:'already-processed'};
   const previous=this.read(key,slot,epoch,bucket.scope);
   if(previous&&previous.volume.ruleKey!==JSON.stringify(rule))return {trained:false,reason:'rule-changed'};
   const result=updateBehaviorProfile(record,previous,{epoch,rule,unresolved:false});
   if(!result.trained)return {trained:false,reason:result.reason};
   const {context,...volume}=result.state.volume;
   const keyText=identity(key,slot,epoch),payload=JSON.stringify({...result.state,volume}),bytes=Buffer.byteLength(payload);
   if(bytes>MAX_BYTES)fail('capacity');
   store.db.prepare(`INSERT INTO behavior_slots VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(key,slot) DO UPDATE SET epoch=excluded.epoch,updated=excluded.updated,
    payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash`)
    .run(key,slot,epoch,bucket.toMs,payload,bytes,digest(keyText+'\n'+payload));
   store.db.prepare('UPDATE behavior_scopes SET revision=?,last_ms=?,epoch=? WHERE key=?')
    .run(digest(randomUUID()),bucket.toMs,epoch,key);
   return {trained:true,reason:result.reason};
 }
 prune(){
  const db=this.store.db,cutoff=this.store.now()-28*DAY;
  const rows=db.prepare('SELECT key,slot FROM behavior_slots WHERE updated<? ORDER BY updated,key,slot LIMIT 16').all(cutoff);
  for(const row of rows)db.prepare('DELETE FROM behavior_slots WHERE key=? AND slot=?').run(row.key,row.slot);
  return rows.length;
 }
}
