import {FirstSeenDecisionJournal,FIRST_SEEN_DECISION_SCHEMA} from './security-first-seen-decisions.js';
import {FirstSeenNoveltyQueue,FIRST_SEEN_NOVELTY_SCHEMA} from './security-first-seen-novelty.js';
import {FirstSeenRecoveryAudit,FIRST_SEEN_AUDIT_SCHEMA,normalizeFirstSeenRecoveryIntent} from './security-first-seen-audit.js';
import {FirstSeenWindowLedger,FIRST_SEEN_WINDOW_SCHEMA,normalizeFirstSeenSealRequest} from './security-first-seen-windows.js';
import {DatabaseSync} from 'node:sqlite';import {randomUUID} from 'node:crypto';import path from 'node:path';import {normalizeClientInstance} from './client-identity.js';
import {firstSeenHash as hash,normalizeFirstSeenNamespace,normalizeFirstSeenObservation,classifyFirstSeenValue,validateFirstSeenReceipt,expiredFirstSeenReceipt,FIRST_SEEN_RECEIPT_TTL_MS} from './security-first-seen-data.js';
import {FirstSeenCopyLedger,FIRST_SEEN_COPY_SCHEMA,normalizeFirstSeenCopies,summarizeFirstSeenCopies} from './security-first-seen-copies.js';
export const FIRST_SEEN_LIMITS=Object.freeze({databaseBytes:8388608,entries:8192,entryBytes:4194304,namespaces:768,namespaceBytes:524288,valueBytes:512,namespaceValueBytes:1024,batch:128,receiptBytes:131072,prune:64});
const L=FIRST_SEEN_LIMITS,APP=0x41545346,DAY=86400000,time=n=>Number.isSafeInteger(n)&&n>=0&&n<=8.64e15,fail=code=>{throw Object.assign(Error(code),{code});};
export function createSecurityFirstSeenStore({enabled=false,...options}={}){return enabled===true?new SecurityFirstSeenStore(options):null;}
// Bounded worker-owned primitive, isolated from the M0 ledger.
// Positive observations and explicitly sealed passive windows; no global absence or first-ever guarantee.
export class SecurityFirstSeenStore{
 #statements=new Map();
 #sql(query){let statement=this.#statements.get(query);if(!statement){statement=this.db.prepare(query);this.#statements.set(query,statement);}return statement;}
 constructor({file,instance,retentionDays=28,infoEnabled=false,now=Date.now,owner=randomUUID(),storageHealth=null,psl=null}){
  normalizeClientInstance(instance);if(!Number.isInteger(retentionDays)||retentionDays<1||retentionDays>90||typeof owner!=='string'||!owner||owner.length>128||!time(now()))fail('security-first-seen-invalid-settings');
  if(storageHealth){const expected=path.resolve(path.dirname(storageHealth.file),'security-first-seen.sqlite'),actual=path.resolve(file);if(process.platform==='win32'?actual.toLowerCase()!==expected.toLowerCase():actual!==expected)fail('security-first-seen-storage-scope');}
  Object.assign(this,{instance,retentionDays,now,owner,storageHealth,psl,infoEnabled:infoEnabled===true});storageHealth?.assertWritable();this.db=new DatabaseSync(file);this.copyLedger=new FirstSeenCopyLedger({db:this.db,sql:q=>this.#sql(q),state:()=>this.state(),now});this.windowLedger=new FirstSeenWindowLedger({db:this.db,sql:q=>this.#sql(q),state:()=>this.state(),now,retentionDays});this.decisions=new FirstSeenDecisionJournal({db:this.db,sql:q=>this.#sql(q),state:()=>this.state(),now,retentionDays});this.noveltyQueue=new FirstSeenNoveltyQueue({db:this.db,sql:q=>this.#sql(q),state:()=>this.state(),now});this.recoveryLog=new FirstSeenRecoveryAudit({db:this.db,sql:q=>this.#sql(q),state:()=>this.state(),now,retentionDays});
  try{
   this.db.exec('PRAGMA busy_timeout=0;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON');const version=this.#sql('PRAGMA user_version').get().user_version,app=this.#sql('PRAGMA application_id').get().application_id;
   if(version===0){if(app!==0||this.#sql("SELECT count(*) n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n)fail('security-first-seen-schema');this.db.exec('PRAGMA journal_mode=DELETE;BEGIN IMMEDIATE');
    try{this.db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,owner TEXT NOT NULL,retention_days INTEGER NOT NULL,created INTEGER NOT NULL,last_clock INTEGER NOT NULL,generation INTEGER NOT NULL,gap_at INTEGER,gap_from INTEGER,gap_to INTEGER,last_sequence INTEGER NOT NULL,entries_count INTEGER NOT NULL,entries_bytes INTEGER NOT NULL,namespaces_count INTEGER NOT NULL,namespaces_bytes INTEGER NOT NULL);'+
     'CREATE TABLE namespaces(key TEXT PRIMARY KEY,created INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);'+
     'CREATE TABLE entries(key TEXT PRIMARY KEY,namespace TEXT NOT NULL REFERENCES namespaces(key),updated INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX entries_age ON entries(updated,key);CREATE INDEX entries_scope ON entries(namespace,updated,key);'+
     'CREATE TABLE receipt(id INTEGER PRIMARY KEY CHECK(id=1),sequence INTEGER NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL,committed_at INTEGER NOT NULL DEFAULT 0);CREATE TABLE maintenance(id INTEGER PRIMARY KEY CHECK(id=1),cursor_created INTEGER,cursor_key TEXT);INSERT INTO maintenance VALUES(1,NULL,NULL);CREATE INDEX namespaces_age ON namespaces(created,key);'+FIRST_SEEN_COPY_SCHEMA+FIRST_SEEN_WINDOW_SCHEMA+FIRST_SEEN_AUDIT_SCHEMA+FIRST_SEEN_NOVELTY_SCHEMA+FIRST_SEEN_DECISION_SCHEMA+'PRAGMA application_id='+APP+';PRAGMA user_version=7;');
     this.#sql('INSERT INTO state VALUES(1,?,?,?,?,?,1,NULL,NULL,NULL,0,0,0,0,0)').run(instance,owner,retentionDays,now(),now());this.db.exec('COMMIT');
    }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}
   }else if(version===1&&app===APP)this.#migrateV1();else if(![2,3,4,5,6,7].includes(version)||app!==APP)fail('security-first-seen-schema');
   if(this.#sql('PRAGMA user_version').get().user_version===2)this.#migrateV2();
   if(this.#sql('PRAGMA user_version').get().user_version===3)this.#migrateV3();
   if(this.#sql('PRAGMA user_version').get().user_version===4)this.#migrateV4();
   if(this.#sql('PRAGMA user_version').get().user_version===5)this.#migrateV5();
   if(this.#sql('PRAGMA user_version').get().user_version===6)this.#migrateV6();
   const columns={state:'id,instance,owner,retention_days,created,last_clock,generation,gap_at,gap_from,gap_to,last_sequence,entries_count,entries_bytes,namespaces_count,namespaces_bytes',namespaces:'key,created,payload,bytes,hash',entries:'key,namespace,updated,payload,bytes,hash',receipt:'id,sequence,fingerprint,payload,bytes,hash,committed_at',maintenance:'id,cursor_created,cursor_key'};
   for(const [table,list]of Object.entries(columns))if(this.#sql('PRAGMA table_info('+table+')').all().map(row=>row.name).join(',')!==list)fail('security-first-seen-schema');
   const state=this.#checkState();this.#limitDatabase();this.#checkAccounting(state);this.#cursor();this.copyLedger.check();this.windowLedger.check();this.recoveryLog.check();this.noveltyQueue.check();this.decisions.check();
   for(const [name,fields]of [['entries_age','updated,key'],['entries_scope','namespace,updated,key'],['namespaces_age','created,key']])if(this.#sql('PRAGMA index_info('+name+')').all().map(row=>row.name).join(',')!==fields)fail('security-first-seen-schema');
   const receipt=this.#receipt();if(state.last_sequence===0?receipt!==null:receipt?.sequence!==state.last_sequence)fail('security-first-seen-corrupt-receipt');
   this.transaction(()=>{const s=this.#checkState(),receipt=this.#receipt();if(s.last_sequence===0?receipt!==null:receipt?.sequence!==s.last_sequence)fail('security-first-seen-corrupt-receipt');if(s.owner!==owner){if(s.generation===Number.MAX_SAFE_INTEGER)fail('security-first-seen-generation-budget');if(now()>s.last_clock)this.#sql('UPDATE state SET generation=generation+1,gap_at=?,gap_from=?,gap_to=? WHERE id=1').run(now(),Math.min(s.gap_from??s.last_clock,s.last_clock),Math.max(s.gap_to??now(),now()));else this.#sql('UPDATE state SET generation=generation+1,gap_at=? WHERE id=1').run(now());}this.#sql('UPDATE state SET owner=? WHERE id=1').run(owner);if(receipt?.needsCompaction)this.#putReceipt(receipt.sequence,receipt.fingerprint,receipt.value,receipt.committedAtMs);},false);
  }catch(e){this.db.close();throw e;}
 }
 state(){return this.#sql('SELECT * FROM state WHERE id=1').get();}
 #checkState(){const s=this.state();if(typeof s.owner!=='string'||!s.owner||s.owner.length>128||s.instance!==this.instance||s.retention_days!==this.retentionDays||!time(s.created)||!time(s.last_clock)||s.created>s.last_clock||this.now()<s.last_clock||!Number.isSafeInteger(s.generation)||s.generation<1||!Number.isSafeInteger(s.last_sequence)||s.last_sequence<0||!['entries_count','entries_bytes','namespaces_count','namespaces_bytes'].every(k=>Number.isSafeInteger(s[k])&&s[k]>=0)||['gap_at','gap_from','gap_to'].some(k=>s[k]!==null&&!time(s[k]))||(s.gap_from===null)!==(s.gap_to===null)||s.gap_from!==null&&s.gap_from>=s.gap_to)fail('security-first-seen-corrupt-state');return s;}
 #limitDatabase(){if(this.#sql('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')fail('security-first-seen-journal');this.db.exec('PRAGMA journal_size_limit=0');const size=this.#sql('PRAGMA page_size').get().page_size;this.db.exec('PRAGMA max_page_count='+Math.floor(L.databaseBytes/size));if(this.#sql('PRAGMA page_count').get().page_count*size>L.databaseBytes)fail('security-first-seen-database-budget');}
 #checkAccounting(s){for(const [table,maxRows,maxBytes]of [['entries',L.entries,L.entryBytes],['namespaces',L.namespaces,L.namespaceBytes]]){const n=this.#sql('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM (SELECT bytes FROM '+table+' LIMIT ?)').get(maxRows+1);if(n.n!==s[table+'_count']||n.bytes!==s[table+'_bytes']||n.n>maxRows||n.bytes>maxBytes)fail('security-first-seen-accounting');}if(this.#sql('SELECT count(*) n FROM (SELECT id FROM receipt LIMIT 2)').get().n>1)fail('security-first-seen-corrupt-receipt');}
 #receiptKey(sequence,fingerprint,at){return 'receipt/'+sequence+'/'+fingerprint+'/'+at;}
 #putReceipt(sequence,fingerprint,value,at){if(!this.db.isTransaction)fail('security-first-seen-transaction-required');validateFirstSeenReceipt(value,sequence);const payload=JSON.stringify(value),bytes=Buffer.byteLength(payload);if(bytes>L.receiptBytes)fail('security-first-seen-receipt-budget');this.#sql('INSERT OR REPLACE INTO receipt VALUES(1,?,?,?,?,?,?)').run(sequence,fingerprint,payload,bytes,hash(this.#receiptKey(sequence,fingerprint,at)+'\n'+payload),at);}
 #migrateV1(){
  const columns={state:'id,instance,owner,retention_days,created,last_clock,generation,gap_at,gap_from,gap_to,last_sequence,entries_count,entries_bytes,namespaces_count,namespaces_bytes',namespaces:'key,created,payload,bytes,hash',entries:'key,namespace,updated,payload,bytes,hash',receipt:'id,sequence,fingerprint,payload,bytes,hash'};
  for(const [table,list]of Object.entries(columns))if(this.#sql('PRAGMA table_info('+table+')').all().map(row=>row.name).join(',')!==list)fail('security-first-seen-schema');
  this.#checkAccounting(this.#checkState());this.#limitDatabase();
  this.transaction(()=>{const s=this.#checkState();this.#checkAccounting(s);const row=this.#sql('SELECT sequence,CASE WHEN octet_length(fingerprint)=64 THEN fingerprint END fingerprint,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM receipt WHERE id=1').get(L.receiptBytes);
   let value,at;if(row){value=validateFirstSeenReceipt(this.decode(row,'receipt',L.receiptBytes),row.sequence);if(!/^[a-f0-9]{64}$/.test(row.fingerprint??'')||value.generation>s.generation||row.sequence!==s.last_sequence)fail('security-first-seen-corrupt-receipt');const observed=value.results.filter(r=>r.state!=='unknown').map(r=>r.lastMs);at=Math.max(s.created,Math.min(s.last_clock,observed.length?Math.min(...observed)-2000:s.created));value={...value,receiptState:'available',receiptTimestampKind:'conservative-migration'};if(this.now()>=at+Math.min(FIRST_SEEN_RECEIPT_TTL_MS,this.retentionDays*DAY))value=expiredFirstSeenReceipt(value,this.now());}else if(s.last_sequence!==0)fail('security-first-seen-corrupt-receipt');
   this.db.exec('ALTER TABLE receipt ADD COLUMN committed_at INTEGER NOT NULL DEFAULT 0;CREATE TABLE maintenance(id INTEGER PRIMARY KEY CHECK(id=1),cursor_created INTEGER,cursor_key TEXT);INSERT INTO maintenance VALUES(1,NULL,NULL);CREATE INDEX namespaces_age ON namespaces(created,key);');
   if(row)this.#putReceipt(row.sequence,row.fingerprint,value,at);this.db.exec('PRAGMA user_version=2');
  },false);
 }
 #migrateV2(){
  const columns={state:'id,instance,owner,retention_days,created,last_clock,generation,gap_at,gap_from,gap_to,last_sequence,entries_count,entries_bytes,namespaces_count,namespaces_bytes',namespaces:'key,created,payload,bytes,hash',entries:'key,namespace,updated,payload,bytes,hash',receipt:'id,sequence,fingerprint,payload,bytes,hash,committed_at',maintenance:'id,cursor_created,cursor_key'};
  for(const [table,list]of Object.entries(columns))if(this.#sql('PRAGMA table_info('+table+')').all().map(row=>row.name).join(',')!==list)fail('security-first-seen-schema');
  this.#checkAccounting(this.#checkState());this.#cursor();this.#receipt();this.#limitDatabase();
  this.transaction(()=>{this.#checkAccounting(this.#checkState());this.db.exec(FIRST_SEEN_COPY_SCHEMA);this.db.exec('PRAGMA user_version=3');},false);
 }
 #migrateV3(){
  const columns={state:'id,instance,owner,retention_days,created,last_clock,generation,gap_at,gap_from,gap_to,last_sequence,entries_count,entries_bytes,namespaces_count,namespaces_bytes',namespaces:'key,created,payload,bytes,hash',entries:'key,namespace,updated,payload,bytes,hash',receipt:'id,sequence,fingerprint,payload,bytes,hash,committed_at',maintenance:'id,cursor_created,cursor_key'};
  for(const [table,list]of Object.entries(columns))if(this.#sql('PRAGMA table_info('+table+')').all().map(row=>row.name).join(',')!==list)fail('security-first-seen-schema');
  this.#checkAccounting(this.#checkState());this.#cursor();this.#receipt();this.copyLedger.check();this.#limitDatabase();
  this.transaction(()=>{const state=this.#checkState(),receipt=this.#receipt();if(state.last_sequence===0?receipt!==null:receipt?.sequence!==state.last_sequence)fail('security-first-seen-corrupt-receipt');this.#checkAccounting(state);this.copyLedger.check();this.db.exec(FIRST_SEEN_WINDOW_SCHEMA);const s=this.state();this.#sql('UPDATE window_state SET unweighted_from=?,unweighted_to=? WHERE id=1').run(s.created,Math.min(8.64e15-1,s.last_clock+2001));this.db.exec('PRAGMA user_version=4');},false);
 }
 #migrateV4(){this.#checkAccounting(this.#checkState());this.copyLedger.check();this.windowLedger.check();this.#limitDatabase();this.transaction(()=>{const s=this.#checkState(),r=this.#receipt();if(s.last_sequence===0?r!==null:r?.sequence!==s.last_sequence)fail('security-first-seen-corrupt-receipt');this.#checkAccounting(s);this.copyLedger.check();this.windowLedger.check();this.db.exec(FIRST_SEEN_AUDIT_SCHEMA);this.db.exec('PRAGMA user_version=5');},false);}
 #cursor(){const row=this.#sql('SELECT cursor_created,CASE WHEN octet_length(cursor_key)<=64 THEN cursor_key END cursor_key,CASE WHEN cursor_key IS NULL OR (typeof(cursor_key)=\'text\' AND octet_length(cursor_key)=64) THEN 0 ELSE 1 END bad FROM maintenance WHERE id=1').get();if(!row||row.bad||(row.cursor_created===null)!==(row.cursor_key===null)||row.cursor_created!==null&&(!time(row.cursor_created)||!(/^[a-f0-9]{64}$/).test(row.cursor_key)))fail('security-first-seen-corrupt-maintenance');return row;}
 #migrateV5(){this.#limitDatabase();this.transaction(()=>{const s=this.#checkState(),r=this.#receipt();if(s.last_sequence===0?r!==null:r?.sequence!==s.last_sequence)fail('security-first-seen-corrupt-receipt');this.#checkAccounting(s);this.copyLedger.check();this.windowLedger.check();this.recoveryLog.check();this.db.exec(FIRST_SEEN_NOVELTY_SCHEMA);this.db.exec('PRAGMA user_version=6');},false);}
 #migrateV6(){this.#limitDatabase();this.transaction(()=>{const s=this.#checkState(),r=this.#receipt();if(s.last_sequence===0?r!==null:r?.sequence!==s.last_sequence)fail('security-first-seen-corrupt-receipt');this.#checkAccounting(s);this.copyLedger.check();this.windowLedger.check();this.recoveryLog.check();this.noveltyQueue.check();this.db.exec(FIRST_SEEN_DECISION_SCHEMA);this.decisions.check();this.db.exec('PRAGMA user_version=7');},false);}
 fence(){const s=this.state();if(s.owner!==this.owner)fail('security-first-seen-stale-writer');if(!time(this.now())||this.now()<s.last_clock)fail('security-first-seen-clock-regression');return s;}
 transaction(fn,fence=true){this.storageHealth?.assertWritable();this.db.exec('BEGIN IMMEDIATE');try{if(fence)this.fence();const result=fn();this.#sql('UPDATE state SET last_clock=? WHERE id=1').run(this.now());this.db.exec('COMMIT');this.storageHealth?.invalidate?.();return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 context(){const s=this.fence();return {generation:s.generation,observingSince:s.created,retainedSince:Math.max(s.created,s.gap_at??s.created,this.now()-this.retentionDays*DAY),retentionDays:this.retentionDays,coverage:'recorded-observations-only',absence:'unknown',completeTraffic:false,firstEver:false,lastInterruptionAt:s.gap_at,gap:s.gap_from===null?null:{fromMs:s.gap_from,toMs:s.gap_to}};}
 decode(row,key,limit){if(!row||typeof row.payload!=='string'||row.actual!==row.bytes||row.bytes>limit||Buffer.byteLength(row.payload)!==row.bytes||hash(key+'\n'+row.payload)!==row.hash)fail('security-first-seen-corrupt-record');return JSON.parse(row.payload);}
 readRow(table,key,limit){if(!['entries','namespaces'].includes(table))fail('security-first-seen-invalid-table');const row=this.#sql('SELECT key'+(table==='entries'?',namespace,updated':',created')+',bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM '+table+' WHERE key=?').get(limit,key);return row;}
 #receipt(){const row=this.#sql('SELECT sequence,committed_at,CASE WHEN octet_length(fingerprint)=64 THEN fingerprint END fingerprint,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM receipt WHERE id=1').get(L.receiptBytes);if(!row)return null;if(!Number.isSafeInteger(row.sequence)||row.sequence<1||!time(row.committed_at)||row.committed_at>this.now()+2000||!/^[a-f0-9]{64}$/.test(row.fingerprint??''))fail('security-first-seen-corrupt-receipt');let value=validateFirstSeenReceipt(this.decode(row,this.#receiptKey(row.sequence,row.fingerprint,row.committed_at),L.receiptBytes),row.sequence);if(value.generation>this.state().generation)fail('security-first-seen-corrupt-receipt');const needsCompaction=value.receiptState!=='expired'&&this.now()>=row.committed_at+Math.min(FIRST_SEEN_RECEIPT_TTL_MS,this.retentionDays*DAY);if(needsCompaction)value=expiredFirstSeenReceipt(value,this.now());return {sequence:row.sequence,fingerprint:row.fingerprint,committedAtMs:row.committed_at,value,needsCompaction};}
 receipt(){this.db.exec('BEGIN');try{this.fence();const result=this.#receipt();this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 account(table,rows,bytes){if(!this.db.isTransaction||!['entries','namespaces'].includes(table))fail('security-first-seen-transaction-required');const s=this.state(),maxRows=table==='entries'?L.entries:L.namespaces,maxBytes=table==='entries'?L.entryBytes:L.namespaceBytes;if(s[table+'_count']+rows>maxRows||s[table+'_bytes']+bytes>maxBytes||s[table+'_count']+rows<0||s[table+'_bytes']+bytes<0)fail('security-first-seen-storage-budget');this.#sql('UPDATE state SET '+table+'_count='+table+'_count+?,'+table+'_bytes='+table+'_bytes+? WHERE id=1').run(rows,bytes);}
 namespaceRow(row){const old=this.readRow('namespaces',row.key,L.namespaceValueBytes);if(old){const value=this.decode(old,row.key,L.namespaceValueBytes);if(normalizeFirstSeenNamespace(value).key!==row.key||value.instance!==this.instance||!time(old.created)||old.created>this.now()+2000)fail('security-first-seen-corrupt-record');}return old;}
 ensureNamespace(row){if(this.namespaceRow(row))return;const bytes=Buffer.byteLength(row.payload);this.account('namespaces',1,bytes);this.#sql('INSERT INTO namespaces VALUES(?,?,?,?,?)').run(row.key,this.now(),row.payload,bytes,hash(row.key+'\n'+row.payload));}
 entry(namespace,value){const key=hash(namespace+'\n'+value),row=this.readRow('entries',key,L.valueBytes);if(!row)return {key,row:null,value:null};const record=this.decode(row,key,L.valueBytes);if(record.version!==1||record.namespace!==namespace||record.value!==value||row.namespace!==namespace||row.updated!==record.lastMs||!time(record.firstMs)||!time(record.lastMs)||record.firstMs>record.lastMs||record.lastMs>this.now()+2000)fail('security-first-seen-corrupt-record');return {key,row,value:record};}
 observeBatch({sequence,mode,observations,copies}={}, {cancelled=()=>false}={}){
  if(mode!=='live'||!Number.isSafeInteger(sequence)||sequence<1||!Array.isArray(observations)||observations.length<1||observations.length>L.batch||typeof cancelled!=='function')fail('security-first-seen-invalid-batch');
  const rows=observations.map(row=>normalizeFirstSeenObservation(row,this.instance)),spec=normalizeFirstSeenCopies(copies,rows),identity=rows.map(row=>[row.key,row.value,row.atMs,row.origin]),fingerprint=hash(JSON.stringify(spec?{version:1,observations:identity,copies:spec}:identity));
  const check=()=>{if(cancelled())fail('security-first-seen-cancelled');};check();return this.transaction(()=>{check();const s=this.state();if(sequence===s.last_sequence){const r=this.#receipt();if(!r||r.fingerprint!==fingerprint)fail('security-first-seen-batch-conflict');if(r.needsCompaction)this.#putReceipt(r.sequence,r.fingerprint,r.value,r.committedAtMs);return {...r.value,duplicate:true,historical:true,currentGeneration:s.generation};}if(sequence!==s.last_sequence+1)fail(sequence<s.last_sequence?'security-first-seen-batch-expired':'security-first-seen-sequence-gap');
   if(rows.some(row=>row.atMs<this.now()-120000||row.atMs>this.now()+2000))fail('security-first-seen-admission-expired');if(!spec)this.windowLedger.markUnweighted(rows);const results=[];let firstRecorded=0,known=0,unknown=0;
   for(const row of rows){check();const classified=classifyFirstSeenValue(row,this.psl);if(classified.value===null){unknown++;results.push({namespace:row.key,state:'unknown',reason:classified.reason});continue;}
    this.ensureNamespace(row);const old=this.entry(row.key,classified.value),expired=old.value&&old.value.lastMs<this.now()-this.retentionDays*DAY,prior=expired?null:old.value,record={version:1,namespace:row.key,value:classified.value,firstMs:Math.min(prior?.firstMs??row.atMs,row.atMs),lastMs:Math.max(prior?.lastMs??row.atMs,row.atMs)},payload=JSON.stringify(record),bytes=Buffer.byteLength(payload);if(bytes>L.valueBytes)fail('security-first-seen-value-budget');
    this.account('entries',old.row?0:1,bytes-(old.row?.bytes??0));this.#sql('INSERT INTO entries VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET updated=excluded.updated,payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash').run(old.key,row.key,record.lastMs,payload,bytes,hash(old.key+'\n'+payload));
    if(prior)known++;else firstRecorded++;results.push({key:old.key,namespace:row.key,value:classified.value,firstMs:record.firstMs,lastMs:record.lastMs,state:prior?'known':'first-recorded',priorObservation:prior?'retained-record':expired?'expired-record':'unknown'});
   }
   check();const copySummary=summarizeFirstSeenCopies(spec,rows,results);if(copySummary){for(const group of spec.groups)this.ensureNamespace(rows[group.indexes[0]]);this.copyLedger.write(copySummary,sequence,s.generation,check);}check();const result={version:1,sequence,generation:s.generation,firstRecorded,known,unknown,results,...(copySummary?{copies:copySummary}:{}),completeTraffic:false,absence:'unknown',eligibleForAlert:false,receiptState:'available'};if(this.infoEnabled&&copySummary&&!this.noveltyQueue.counts().expired){const admission=new Map();this.noveltyQueue.append(result,{cancelled,admit:(namespace,fromMs)=>{const k=namespace+'/'+fromMs;if(!admission.has(k))admission.set(k,this.windowLedger.mayWarmup(namespace,fromMs));return admission.get(k);}});}check();this.#putReceipt(sequence,fingerprint,result,this.now());this.#sql('UPDATE state SET last_sequence=? WHERE id=1').run(sequence);return {...result,duplicate:false,historical:false,currentGeneration:s.generation};
  });
 }
 get(namespace,value){this.db.exec('BEGIN');try{const result=this.#get(namespace,value);this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 copyWindow(namespace,fromMs){this.db.exec('BEGIN');try{this.fence();const ns=normalizeFirstSeenNamespace(namespace);if(ns.config.instance!==this.instance)fail('security-first-seen-invalid-input');const metadata=this.namespaceRow(ns),result=this.copyLedger.read(ns.key,fromMs);if(result.record&&!metadata)fail('security-first-seen-corrupt-copies');this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 sealWindow(input,{cancelled=()=>false}={}){if(typeof cancelled!=='function')fail('security-first-seen-invalid-seal');const request=normalizeFirstSeenSealRequest(input,this.instance,this.now()),check=()=>{if(cancelled())fail('security-first-seen-cancelled');};check();return this.transaction(()=>{check();const copy=this.copyLedger.read(request.ns.key,request.claim.fromMs);return this.windowLedger.write(request,copy,row=>this.ensureNamespace(row),check);});}
 windowSeal(namespace,fromMs){return this.#windowRead(namespace,key=>this.windowLedger.read(key,fromMs));}
 windowStreak(namespace){return this.#windowRead(namespace,key=>this.windowLedger.streak(key));}
 // Read-only persistent assessment, not authorization to deliver. The owner
 // must also check RAM source/loss/recovery gates and revalidate this revision
 // when persisting a decision; pending RAM gaps cannot be seen by SQLite.
 // Private owner RPC. A keyset cursor limits each turn to four assessments.
 // Wait for lateness, keep prepared records for explicit delivery reconciliation.
 selectNovelty(request,{cancelled=()=>false}={}){
  const expected=request?.expectedState;
  if(!request||Object.keys(request).sort().join(',')!=='after,expectedState'||
     !expected||Object.keys(expected).sort().join(',')!=='generation,lastSequence'||
     !Number.isSafeInteger(expected.generation)||expected.generation<1||
     !Number.isSafeInteger(expected.lastSequence)||expected.lastSequence<0||
     request.after!==null&&(typeof request.after!=='string'||!/^[a-f0-9]{64}$/.test(request.after))||
     typeof cancelled!=='function')fail('security-first-seen-invalid-selection');
  const check=()=>{if(cancelled())fail('security-first-seen-cancelled');};
  check();
  return this.transaction(()=>{
   const s=this.fence();
   if(s.generation!==expected.generation||s.last_sequence!==expected.lastSequence)
    fail('security-first-seen-selection-conflict');
   const page=this.noveltyQueue.page({after:request.after,limit:4});
   const result={version:1,generation:s.generation,lastSequence:s.last_sequence,
    after:page.after,checked:0,waiting:0,retired:[],candidate:null,eligibleForAlert:false};
   for(const item of page.items){
    check();
    result.checked++;
    const assessment=this.#assessNovelty(item.key,s,{});
    const id=hash(JSON.stringify(['first-seen-info',1,item.key]));
    const prior=this.decisions.get(id);
    if(prior&&prior.evidence.ticketKey!==item.key)fail('security-first-seen-decision-conflict');
    if(prior&&prior.status!=='prepared'){
     this.noveltyQueue.retire(this.noveltyQueue.get(item.key));
     result.retired.push(prior.status);
     continue;
    }
    if(assessment.readyForInfo){
     const e=assessment.evidence;
     result.candidate={key:item.key,id:e.id,revision:e.revision,fromMs:item.fromMs,
      namespace:e.namespace,prepared:Boolean(prior)};
     result.after=result.checked<page.items.length||page.hasMore?item.key:null;
     break;
    }
    const reason=assessment.state;
    const terminal=['ticket-interrupted','observation-superseded','window-not-retained',
     'window-interrupted','baseline-outside-continuity','baseline-warming-up',
     'baseline-stale','baseline-interrupted'].includes(reason);
    // Expiry is accounted for by prune. An uncertain delivery requires
    // reconciliation against the receiver before changing the frozen decision.
    if(!terminal||prior){result.waiting++;continue;}
    this.noveltyQueue.retire(this.noveltyQueue.get(item.key));
    result.retired.push(reason);
   }
   check();
   return result;
  });
 }
 // Only the owner can request the original payload. A later sequence may
 // refresh the proof, but must never replace a payload with an uncertain ACK.
 noveltyOffer(input,{cancelled=()=>false}={}){
  const expected=input?.expectedState;
  if(!input||Object.keys(input).sort().join(',')!=='expectedState,id,revision'||
     ![input.id,input.revision].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||
     !expected||Object.keys(expected).sort().join(',')!=='generation,lastSequence'||
     !Number.isSafeInteger(expected.generation)||expected.generation<1||
     !Number.isSafeInteger(expected.lastSequence)||expected.lastSequence<0||
     typeof cancelled!=='function')fail('security-first-seen-invalid-offer');
  this.db.exec('BEGIN');
  try{
   const state=this.fence();
   if(cancelled())fail('security-first-seen-cancelled');
   const old=this.decisions.get(input.id);
   if(state.generation!==expected.generation||state.last_sequence!==expected.lastSequence||
      old?.status!=='prepared'||old.evidence.revision!==input.revision||
      this.now()>=old.preparedAtMs+86400000)fail('security-first-seen-offer-conflict');
   const proof=this.#assessNovelty(old.evidence.ticketKey,state,{});
   if(!proof.readyForInfo||proof.evidence.id!==input.id||
      proof.evidence.revision!==hash(JSON.stringify(Object.fromEntries(
       Object.entries(old.evidence).filter(([k])=>k!=='id'&&k!=='revision')
        .map(([k,v])=>[k,k==='atSequence'?state.last_sequence:v])))))
    fail('security-first-seen-offer-conflict');
   if(cancelled())fail('security-first-seen-cancelled');
   this.db.exec('COMMIT');
   return {id:old.id,revision:old.revision,evidence:old.evidence,preparedAtMs:old.preparedAtMs};
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 // Seek the status/age index even when the pending ticket has expired.
 // Only opaque identifiers cross the bridge for an interrupted delivery.
 unconfirmedInfo({after=null}={}){
  if(after!==null&&(!after||Object.keys(after).sort().join(',')!=='id,updated'||
     !Number.isSafeInteger(after.updated)||after.updated<0||
     typeof after.id!=='string'||!/^[a-f0-9]{64}$/.test(after.id)))
    fail('security-first-seen-invalid-info-cursor');
  this.db.exec('BEGIN');
  try{
   const s=this.fence();
   const rows=this.#sql("SELECT id,updated FROM novelty_decisions INDEXED BY novelty_decision_age WHERE status='prepared' AND (updated,id)>(?,?) ORDER BY updated,id LIMIT 5")
    .all(after?.updated??-1,after?.id??'');
   let identity=null,checked=0;
   for(const row of rows.slice(0,4)){
    checked++;
    const v=this.decisions.get(row.id);
    if(v?.status!=='prepared'||v.updatedAtMs!==row.updated)fail('security-first-seen-decision-corrupt');
    const interrupted=v.evidence.generation!==s.generation;
    const stale=this.now()>=v.evidence.toMs+86400000;
    if(!interrupted&&!stale)continue;
    identity={eventId:v.id,fingerprint:v.evidence.revision};
    break;
   }
   const cursor=rows.length>checked?{...rows[checked-1]}:null;
   this.db.exec('COMMIT');
   return {identity,checked,after:cursor,generation:s.generation,lastSequence:s.last_sequence};
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 reconcileInfoReceipt(request,{cancelled=()=>false}={}){
  const expected=request?.expectedState;
  if(!request||Object.keys(request).sort().join(',')!=='expectedState,identity,outcome'||
     !expected||Object.keys(expected).sort().join(',')!=='generation,lastSequence'||
     !request.identity||Object.keys(request.identity).sort().join(',')!=='eventId,fingerprint'||
     typeof cancelled!=='function')fail('security-first-seen-invalid-info-recovery');
  return this.transaction(()=>{
   const s=this.fence();
   if(s.generation!==expected.generation||s.last_sequence!==expected.lastSequence)
    fail('security-first-seen-info-recovery-conflict');
   if(cancelled())fail('security-first-seen-cancelled');
   const {eventId,fingerprint}=request.identity,prior=this.decisions.get(eventId);
   if(!prior||prior.evidence.revision!==fingerprint||
      prior.evidence.generation===s.generation&&this.now()<prior.evidence.toMs+86400000)
    fail('security-first-seen-info-recovery-conflict');
   // A negative lookup is never a delivery. Keep its uncertainty throughout
   // the receiver's full receipt horizon, including the last legal send time.
   if(request.outcome===null){
    if(prior.status!=='prepared')fail('security-first-seen-info-recovery-conflict');
    if(this.now()<prior.evidence.toMs+29*86400000)
     return {id:eventId,status:'unconfirmed',duplicate:false,revision:1};
    const invalid=this.decisions.invalidate(eventId,{revision:1,reason:'delivery-history-incomplete'});
    if(cancelled())fail('security-first-seen-cancelled');
    return {id:eventId,status:invalid.status,revision:invalid.revision,duplicate:false};
   }
   const saved=this.decisions.reconcileReceipt(eventId,{revision:1,outcome:request.outcome});
   const ticket=this.noveltyQueue.get(saved.evidence.ticketKey);
   if(ticket)this.noveltyQueue.retire(ticket);
   if(cancelled())fail('security-first-seen-cancelled');
   return {id:saved.id,status:saved.status,duplicate:saved.duplicate,revision:saved.revision};
  });
 }
 commitInfoReceipt(request,{cancelled=()=>false}={}){
  if(!request||Object.keys(request).sort().join(',')!=='id,outcome,revision'||
     request.revision!==1||typeof cancelled!=='function')fail('security-first-seen-invalid-receipt');
  return this.transaction(()=>{
   if(cancelled())fail('security-first-seen-cancelled');
   const decision=this.decisions.get(request.id);
   const ack=request.outcome;
   if(!decision||ack?.outcome!=='opened'||!Number.isSafeInteger(ack.epoch)||ack.epoch<1||
      ack.receiptId!==hash(JSON.stringify(['first-seen-receipt',request.id,decision.evidence.revision,ack.epoch])))
    fail('security-first-seen-invalid-receipt');
   const saved=this.decisions.acknowledge(request.id,request);
   const ticket=this.noveltyQueue.get(saved.evidence.ticketKey);
   if(ticket)this.noveltyQueue.retire(ticket);
   else if(!saved.duplicate)fail('security-first-seen-missing-ticket');
   if(cancelled())fail('security-first-seen-cancelled');
   return {id:saved.id,status:saved.status,duplicate:saved.duplicate,revision:saved.revision};
  });
 }
 prepareNovelty(request,{cancelled=()=>false}={}){
  const expected=request?.expectedState;
  const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  if(!request||Object.keys(request).sort().join(',')!=='expectedState,key,revision'||
     !digest(request.key)||!digest(request.revision)||!expected||
     Object.keys(expected).sort().join(',')!=='generation,lastSequence'||
     !Number.isSafeInteger(expected.generation)||expected.generation<1||
     !Number.isSafeInteger(expected.lastSequence)||expected.lastSequence<0||
     typeof cancelled!=='function')fail('security-first-seen-invalid-preparation');
  const check=()=>{if(cancelled())fail('security-first-seen-cancelled');};
  check();
  return this.transaction(()=>{
   const s=this.fence();
   check();
   if(s.generation!==expected.generation||s.last_sequence!==expected.lastSequence)
    fail('security-first-seen-preparation-conflict');
   const assessment=this.#assessNovelty(request.key,s,{});
   if(!assessment.readyForInfo||assessment.evidence?.revision!==request.revision)
    fail('security-first-seen-preparation-conflict');
   if(!this.decisions.get(assessment.evidence.id)){
    const capacity=this.decisions.releaseDelivered();
    if(capacity.state==='saturated')return {status:'saturated',eligibleForAlert:false};
   }
   const decision=this.decisions.prepare(assessment.evidence,{cancelled});
   check();
   return {id:decision.id,revision:decision.revision,status:decision.status,
    evidenceRevision:decision.evidence.revision,duplicate:decision.duplicate,eligibleForAlert:false};
  });
 }
 assessNovelty(request,{cancelled=()=>false}={}){
  const e=request?.expectedState;
  if(!request||Object.keys(request).sort().join(',')!=='expectedState,key'||typeof request.key!=='string'||!/^[a-f0-9]{64}$/.test(request.key)||!e||Object.keys(e).sort().join(',')!=='generation,lastSequence'||!Number.isSafeInteger(e.generation)||e.generation<1||!Number.isSafeInteger(e.lastSequence)||e.lastSequence<0||typeof cancelled!=='function')fail('security-first-seen-invalid-assessment');
  this.db.exec('BEGIN');try{
   const s=this.fence();if(cancelled())fail('security-first-seen-cancelled');
   if(s.generation!==e.generation||s.last_sequence!==e.lastSequence)fail('security-first-seen-assessment-conflict');
   const base={version:1,key:request.key,generation:s.generation,lastSequence:s.last_sequence,evaluatedAtMs:this.now(),readyForInfo:false,eligibleForAlert:false,alerts:false,completeTraffic:false,firstEver:false,evidence:null};
   const result=this.#assessNovelty(request.key,s,base);
   if(cancelled())fail('security-first-seen-cancelled');this.db.exec('COMMIT');return result;
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 #assessNovelty(key,s,base){
  const ticket=this.noveltyQueue.get(key),done=state=>({...base,state});
  if(!ticket)return done('ticket-not-recorded');
  if(ticket.sequence>s.last_sequence)return done('ticket-not-committed');
  if(ticket.generation!==s.generation)return done('ticket-interrupted');
  if(this.now()>=ticket.createdAtMs+86400000)return done('ticket-expired');
  // Expiry is a durable loss counter, not permission to silently resume alerts.
  if(this.noveltyQueue.counts().expired)return done('delivery-history-incomplete');
  const row=this.readRow('namespaces',ticket.namespace,L.namespaceValueBytes);
  if(!row)fail('security-first-seen-corrupt-record');
  const ns=normalizeFirstSeenNamespace(this.decode(row,ticket.namespace,L.namespaceValueBytes));
  if(ns.key!==ticket.namespace||ns.config.instance!==this.instance)fail('security-first-seen-corrupt-record');
  this.namespaceRow(ns);
  const observed=this.#get(ns.config,ticket.value);
  if(observed.state!=='known')return done('observation-unavailable');
  if(observed.record.firstMs!==ticket.firstMs||observed.record.value!==ticket.value)return done('observation-superseded');
  const seal=this.windowLedger.read(ticket.namespace,ticket.fromMs);
  if(seal.state!=='sealed-passive-window')return done('window-'+seal.state);
  if(seal.record.generation!==ticket.generation||seal.record.atSequence<ticket.sequence)return done('window-before-observation');
  const warmup=this.windowLedger.warmup(ticket.namespace,ticket.fromMs);
  if(!warmup.baselineReady)return done('baseline-'+warmup.state);
  const evidence={version:1,ticketKey:ticket.key,instance:this.instance,namespace:ns.config,value:ticket.value,firstMs:ticket.firstMs,fromMs:ticket.fromMs,toMs:ticket.fromMs+300000,generation:s.generation,observationSequence:ticket.sequence,atSequence:s.last_sequence,sealFingerprint:seal.record.fingerprint,baselineFromMs:warmup.baselineFromMs,baselineToMs:warmup.baselineToMs,observedWindows:warmup.observedWindows,requiredWindows:warmup.requiredWindows,coverage:'captured-passive-cursor-windows',completeTraffic:false,firstEver:false};
  return {...base,state:'ready-for-info',readyForInfo:true,evidence:{...evidence,id:hash(JSON.stringify(['first-seen-info',1,ticket.key])),revision:hash(JSON.stringify(evidence))}};
 }
 windowWarmup(request,{cancelled=()=>false}={}){
  const e=request?.expectedState;
  if(!request||Object.keys(request).sort().join(',')!=='expectedState,fromMs,namespace'||!time(request.fromMs)||request.fromMs%300000||!e||Object.keys(e).sort().join(',')!=='generation,lastSequence'||!Number.isSafeInteger(e.generation)||e.generation<1||!Number.isSafeInteger(e.lastSequence)||e.lastSequence<0||typeof cancelled!=='function')fail('security-first-seen-invalid-warmup');
  const ns=normalizeFirstSeenNamespace(request.namespace);if(ns.config.instance!==this.instance)fail('security-first-seen-invalid-input');
  this.db.exec('BEGIN');try{
   const s=this.fence();if(cancelled())fail('security-first-seen-cancelled');
   if(s.generation!==e.generation||s.last_sequence!==e.lastSequence)fail('security-first-seen-warmup-conflict');
   const metadata=this.namespaceRow(ns),result=this.windowLedger.warmup(ns.key,request.fromMs);
   if(!metadata&&!['not-recorded','not-retained'].includes(result.state))fail('security-first-seen-corrupt-window');
   if(cancelled())fail('security-first-seen-cancelled');this.db.exec('COMMIT');return result;
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 #windowRead(namespace,read){this.db.exec('BEGIN');try{this.fence();const ns=normalizeFirstSeenNamespace(namespace);if(ns.config.instance!==this.instance)fail('security-first-seen-invalid-input');const metadata=this.namespaceRow(ns),result=read(ns.key);if(result.record&&!metadata)fail('security-first-seen-corrupt-window');this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 snapshot(){this.db.exec('BEGIN');try{const s=this.fence(),receipt=this.#receipt(),cursor=this.#cursor(),result={version:1,schemaVersion:7,decisions:this.decisions.counts(),unconfirmedInfoCount:this.#sql("SELECT count(*) n FROM novelty_decisions INDEXED BY novelty_decision_age WHERE status='prepared'").get().n,novelty:this.noveltyQueue.counts(),recoveryRows:this.recoveryLog.counts().rows,copyRows:this.copyLedger.count(),sealRows:this.windowLedger.counts().rows,streakRows:this.windowLedger.counts().streak_rows,instance:this.instance,context:this.context(),lastSequence:s.last_sequence,nextSequence:s.last_sequence<Number.MAX_SAFE_INTEGER?s.last_sequence+1:null,entries:s.entries_count,namespaces:s.namespaces_count,receipt:receipt?{sequence:receipt.sequence,state:receipt.value.receiptState,committedAtMs:receipt.committedAtMs,resultCount:receipt.value.results.length}:null,cleanupCursorActive:cursor.cursor_key!==null};this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 #get(namespace,value){const ns=normalizeFirstSeenNamespace(namespace);if(ns.config.instance!==this.instance)fail('security-first-seen-invalid-input');const context=this.context(),row=normalizeFirstSeenObservation({namespace:ns.config,value,atMs:this.now(),origin:ns.config.kind==='country'?'observed-geoip':'observed-query'},this.instance),classified=classifyFirstSeenValue(row,this.psl);if(classified.value===null)return {state:'unknown',reason:classified.reason,record:null,context};const storedNamespace=this.namespaceRow(ns),old=this.entry(ns.key,classified.value);if(old.row&&!storedNamespace)fail('security-first-seen-corrupt-record');return {state:!old.value?'not-recorded':old.value.lastMs<this.now()-this.retentionDays*DAY?'not-retained':'known',record:old.value&&old.value.lastMs>=this.now()-this.retentionDays*DAY?old.value:null,context};}
 beginRecovery(input,{cancelled=()=>false}={}){normalizeFirstSeenRecoveryIntent(input);if(typeof cancelled!=='function')fail('security-first-seen-invalid-recovery-intent');return this.transaction(()=>{if(cancelled())fail('security-first-seen-cancelled');const result=this.recoveryLog.begin(input);if(cancelled())fail('security-first-seen-cancelled');return result;});}
 recoveryAudit(input){this.db.exec('BEGIN');try{this.fence();const result=this.recoveryLog.page(input);this.db.exec('COMMIT');return result;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 noteGap(from,to,{expectedState=null,auditToken=null,cancelled=()=>false}={}){if(expectedState!==null&&(!expectedState||Object.keys(expectedState).sort().join(',')!=='generation,lastSequence'||!Number.isSafeInteger(expectedState.generation)||expectedState.generation<1||!Number.isSafeInteger(expectedState.lastSequence)||expectedState.lastSequence<0))fail('security-first-seen-invalid-gap');if(!time(from)||!time(to)||from>=to||from>this.now()||to>this.now()+3600000||typeof cancelled!=='function'||auditToken!==null&&(typeof auditToken!=='string'||!/^[a-f0-9]{32}$/.test(auditToken)||!expectedState))fail('security-first-seen-invalid-gap');return this.transaction(()=>{if(cancelled())fail('security-first-seen-cancelled');const s=this.state();if(expectedState&&(s.generation!==expectedState.generation||s.last_sequence!==expectedState.lastSequence))fail('security-first-seen-recovery-conflict');const intent=auditToken===null?null:this.recoveryLog.require(auditToken,from,to,expectedState);
  // A coverage repair cannot implicitly clear lost Info history. The distinct
  // signed-in operation must match the exact loss count read in its preview.
  if(intent?.action==='restart-info'){
   const queue=this.noveltyQueue.counts();
   if(!this.infoEnabled||queue.rows!==0||queue.expired!==intent.expiredTickets||
      this.#sql("SELECT 1 FROM novelty_decisions INDEXED BY novelty_decision_age WHERE status='prepared' LIMIT 1").get())
    fail('security-first-seen-recovery-conflict');
   const cleared=this.#sql('UPDATE novelty_state SET expired=0 WHERE id=1 AND rows=0 AND expired=?').run(intent.expiredTickets);
   if(cleared.changes!==1)fail('security-first-seen-recovery-conflict');
  }
  if(s.generation===Number.MAX_SAFE_INTEGER)fail('security-first-seen-generation-budget');this.#sql('UPDATE state SET generation=generation+1,gap_at=?,gap_from=?,gap_to=? WHERE id=1').run(this.now(),Math.min(s.gap_from??from,from),Math.max(s.gap_to??to,to));const recovery=intent?this.recoveryLog.apply(intent,s.generation+1):null;if(cancelled())fail('security-first-seen-cancelled');return {...this.context(),...(recovery?{recovery}:{})};});}
 prune(){return this.transaction(()=>{const removedDecisions=this.decisions.prune(),removedNovelty=this.noveltyQueue.prune(),removedRecovery=this.recoveryLog.prune(),removedWindows=this.windowLedger.prune(),removedCopies=this.copyLedger.prune();const cutoff=this.now()-this.retentionDays*DAY,rows=this.#sql('SELECT key,bytes FROM entries WHERE updated<? ORDER BY updated,key LIMIT ?').all(cutoff,L.prune);for(const row of rows)this.#sql('DELETE FROM entries WHERE key=?').run(row.key);this.account('entries',-rows.length,-rows.reduce((n,row)=>n+row.bytes,0));const receipt=this.#receipt();if(receipt?.needsCompaction)this.#putReceipt(receipt.sequence,receipt.fingerprint,receipt.value,receipt.committedAtMs);const held=new Set(receipt?.value.results.map(r=>r.namespace)??[]),cursor=this.#cursor(),candidates=cursor.cursor_key===null?this.#sql('SELECT key,created,bytes FROM namespaces INDEXED BY namespaces_age WHERE created<? ORDER BY created,key LIMIT 65').all(cutoff):this.#sql('SELECT key,created,bytes FROM namespaces INDEXED BY namespaces_age WHERE created<? AND (created,key)>(?,?) ORDER BY created,key LIMIT 65').all(cutoff,cursor.cursor_created,cursor.cursor_key);let removedNamespaces=0,bytes=0;
  for(const row of candidates.slice(0,64)){if(!time(row.created)||!(/^[a-f0-9]{64}$/).test(row.key)||!Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>L.namespaceValueBytes)fail('security-first-seen-corrupt-record');if(held.has(row.key)||this.#sql('SELECT 1 FROM entries INDEXED BY entries_scope WHERE namespace=? LIMIT 1').get(row.key)||this.#sql('SELECT 1 FROM copy_windows WHERE namespace=? LIMIT 1').get(row.key)||this.#sql('SELECT 1 FROM window_seals WHERE namespace=? LIMIT 1').get(row.key)||this.#sql('SELECT 1 FROM window_streaks WHERE namespace=? LIMIT 1').get(row.key)||this.#sql('SELECT 1 FROM novelty_pending WHERE namespace=? LIMIT 1').get(row.key)||this.#sql('SELECT 1 FROM novelty_decisions WHERE namespace=? LIMIT 1').get(row.key))continue;this.#sql('DELETE FROM namespaces WHERE key=?').run(row.key);removedNamespaces++;bytes+=row.bytes;}this.account('namespaces',-removedNamespaces,-bytes);const more=candidates.length>64,last=more?candidates[63]:null;this.#sql('UPDATE maintenance SET cursor_created=?,cursor_key=? WHERE id=1').run(last?.created??null,last?.key??null);return {removed:rows.length,removedDecisions,removedNovelty,removedRecovery,removedCopies,...removedWindows,removedNamespaces,namespaceScanned:Math.min(candidates.length,64),namespaceHasMore:more,expiredReceipt:Boolean(receipt?.needsCompaction),absence:'unknown'};});}
 close(){if(!this.closed){this.closed=true;this.#statements.clear();this.db.close();}}
}
