import {firstSeenInfoRecord} from './security-alert-lifecycle.js';
import {DatabaseSync} from 'node:sqlite';import crypto from 'node:crypto';
import {normalizeClientInstance} from './client-identity.js';
import {securityGapIdentity} from './security-core-gap.js';
import {normalizeAlertListRequest,normalizeAlertAuditRequest,validateAlertAudit} from './security-alert-data.js';
import {volumeAlertSignal,reduceVolumeAlert,transitionVolumeAlert,validateVolumeAlertRecord,volumeAlertBlocksLearning} from './security-alert-lifecycle.js';
export const SECURITY_ALERT_LIMITS=Object.freeze({databaseBytes:16777216,alerts:1024,alertBytes:4194304,receipts:8192,receiptBytes:2097152,audit:8192,auditBytes:2097152,deliveryAgeMs:86400000,retentionMs:28*86400000});
const L=SECURITY_ALERT_LIMITS,APP=0x4154414c,fail=code=>{throw Object.assign(Error(code),{code});},sha=s=>crypto.createHash('sha256').update(s).digest('hex'),caps={alerts:[L.alerts,L.alertBytes],receipts:[L.receipts,L.receiptBytes],audit:[L.audit,L.auditBytes]};
// Alert Center primitive, constructed only by explicit worker opt-in. No HTTP, queue or M0 attachment.
export class SecurityAlertStore{
 constructor(file,instance,{now=Date.now,owner=crypto.randomUUID(),storageHealth=null}={}){
  normalizeClientInstance(instance);if(typeof owner!=='string'||!owner||owner.length>128)fail('security-alert-invalid-owner');Object.assign(this,{instance,now,owner,storageHealth});storageHealth?.assertWritable();this.db=new DatabaseSync(file);
  try{this.db.exec('PRAGMA busy_timeout=0;PRAGMA synchronous=FULL');const v=this.db.prepare('PRAGMA user_version').get().user_version,a=this.db.prepare('PRAGMA application_id').get().application_id;
   if(v===0){if(a||this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n)fail('security-alert-schema');this.db.exec('PRAGMA journal_mode=DELETE;BEGIN IMMEDIATE');try{this.db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,owner TEXT NOT NULL,epoch INTEGER NOT NULL,last_clock INTEGER NOT NULL,alerts_count INTEGER NOT NULL,alerts_bytes INTEGER NOT NULL,receipts_count INTEGER NOT NULL,receipts_bytes INTEGER NOT NULL,audit_count INTEGER NOT NULL,audit_bytes INTEGER NOT NULL);CREATE TABLE alerts(key TEXT PRIMARY KEY,updated INTEGER NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX alerts_expiry ON alerts(status,updated,key);CREATE TABLE receipts(event_id TEXT PRIMARY KEY,key TEXT NOT NULL,created INTEGER NOT NULL,fingerprint TEXT NOT NULL,outcome TEXT NOT NULL,bytes INTEGER NOT NULL);CREATE INDEX receipts_expiry ON receipts(created,event_id);CREATE TABLE audit(id INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX audit_expiry ON audit(created,id);PRAGMA application_id='+APP+';PRAGMA user_version=1;');this.db.prepare('INSERT INTO state VALUES(1,?,?,1,?,0,0,0,0,0,0)').run(instance,owner,now());this.db.exec('COMMIT');}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
   else if(v!==1||a!==APP)fail('security-alert-schema');
   const schema={state:'id,instance,owner,epoch,last_clock,alerts_count,alerts_bytes,receipts_count,receipts_bytes,audit_count,audit_bytes',alerts:'key,updated,status,payload,bytes,hash',receipts:'event_id,key,created,fingerprint,outcome,bytes',audit:'id,created,payload,bytes,hash'};for(const [t,columns]of Object.entries(schema))if(this.db.prepare('PRAGMA table_info('+t+')').all().map(r=>r.name).join(',')!==columns)fail('security-alert-schema');
   if(this.state().instance!==instance)fail('security-alert-instance');if(!Number.isSafeInteger(this.state().epoch)||this.state().epoch<1||!Number.isSafeInteger(this.state().last_clock))fail('security-alert-corrupt-state');if(this.db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')fail('security-alert-journal');this.db.exec('PRAGMA journal_size_limit=0');const size=this.db.prepare('PRAGMA page_size').get().page_size;this.db.exec('PRAGMA max_page_count='+Math.floor(L.databaseBytes/size));if(this.db.prepare('PRAGMA page_count').get().page_count*size>L.databaseBytes)fail('security-alert-database-budget');
   for(const [t,[maxRows,maxBytes]]of Object.entries(caps)){const n=this.db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM (SELECT bytes FROM '+t+' LIMIT ?)').get(maxRows+1),s=this.state();if(n.n!==s[t+'_count']||n.bytes!==s[t+'_bytes']||n.n>maxRows||n.bytes>maxBytes)fail('security-alert-accounting');}
   this.transaction(()=>{this.db.exec('CREATE INDEX IF NOT EXISTS alerts_recent ON alerts(updated,key)');this.db.prepare('UPDATE state SET owner=? WHERE id=1').run(owner);},false);
  }catch(e){this.db.close();throw e;}
 }
 state(){return this.db.prepare('SELECT * FROM state WHERE id=1').get();}
 recordGapIntent(ticket){const identity=securityGapIdentity(ticket);if(ticket.instance!==this.instance||ticket.toMs>this.now())fail('security-alert-gap-context');return this.transaction(()=>{
  if(ticket.epoch!==this.state().epoch)fail('security-alert-epoch-context-required');
    const old=this.db.prepare('SELECT CASE WHEN length(key)<=64 THEN key END key,CASE WHEN length(fingerprint)<=64 THEN fingerprint END fingerprint,CASE WHEN length(outcome)<=32 THEN outcome END outcome FROM receipts WHERE event_id=?').get(identity.eventId);
  if(old){if(old.key!==identity.eventId||old.fingerprint!==identity.fingerprint||old.outcome!=='gap-recovery-intent')fail('security-alert-event-conflict');return {recorded:true,...identity,epoch:ticket.epoch,duplicate:true};}
  const bytes=identity.eventId.length*2+identity.fingerprint.length+19+24;this.account('receipts',1,bytes);this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(identity.eventId,identity.eventId,this.now(),identity.fingerprint,'gap-recovery-intent',bytes);
  this.audit({action:'gap-recovery-intent',actor:'system',atMs:this.now(),instance:ticket.instance,fromMs:ticket.fromMs,toMs:ticket.toMs,sequence:ticket.sequence,checkpointHash:ticket.checkpointHash,epoch:ticket.epoch,eventId:identity.eventId});
  return {recorded:true,...identity,epoch:ticket.epoch,duplicate:false};
 });}
 transaction(fn,fence=true){this.storageHealth?.assertWritable();this.db.exec('BEGIN IMMEDIATE');try{const s=this.state();if(fence&&s.owner!==this.owner)fail('security-alert-stale-writer');if(!Number.isSafeInteger(this.now())||this.now()<s.last_clock)fail('security-alert-clock-regression');const v=fn();this.db.prepare('UPDATE state SET last_clock=? WHERE id=1').run(this.now());this.db.exec('COMMIT');this.storageHealth?.invalidate?.();return v;}catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw e;}}
 account(table,rows,bytes){if(!this.db.isTransaction||!Object.hasOwn(caps,table)||this.state().owner!==this.owner)fail('security-alert-transaction-required');const s=this.state(),[maxRows,maxBytes]=caps[table];if(s[table+'_count']+rows>maxRows||s[table+'_bytes']+bytes>maxBytes)fail('security-alert-storage-budget');this.db.prepare('UPDATE state SET '+table+'_count='+table+'_count+?,'+table+'_bytes='+table+'_bytes+? WHERE id=1').run(rows,bytes);}
 get(key){if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))fail('security-alert-invalid-key');const r=this.db.prepare('SELECT key,updated,status,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=8192 THEN payload END payload FROM alerts WHERE key=?').get(key);if(!r)return null;if(typeof r.payload!=='string'||r.actual!==r.bytes||Buffer.byteLength(r.payload)!==r.bytes||sha(key+'\n'+r.payload)!==r.hash)fail('security-alert-corrupt-record');const value=validateVolumeAlertRecord(JSON.parse(r.payload));if(value.key!==key||value.instance!==this.instance||value.status!==r.status||value.lastMs!==r.updated)fail('security-alert-corrupt-record');return value.epoch<this.state().epoch?{...value,evidenceState:'invalidated'}:value;}
 put(record){const body=JSON.stringify(validateVolumeAlertRecord(record)),bytes=Buffer.byteLength(body),old=this.db.prepare('SELECT bytes FROM alerts WHERE key=?').get(record.key);this.account('alerts',old?0:1,bytes-(old?.bytes??0));this.db.prepare('INSERT INTO alerts VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET updated=excluded.updated,status=excluded.status,payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash').run(record.key,record.lastMs,record.status,body,bytes,sha(record.key+'\n'+body));}
 audit(event){const body=JSON.stringify(event),bytes=Buffer.byteLength(body);if(bytes>1024)fail('security-alert-audit-budget');this.account('audit',1,bytes);this.db.prepare('INSERT INTO audit(created,payload,bytes,hash) VALUES(?,?,?,?)').run(this.now(),body,bytes,sha(body));}
 // Receipt lookup never creates an incident. Keep this identity stable after
 // a lost ACK, even when the user has since resolved the incident.
 // Receipt-only reconciliation across ownership and epoch changes. The
 // destination's original epoch comes from the incident, never the caller.
 recoverFirstSeenInfo(identity){
  if(!identity||Object.keys(identity).sort().join(',')!=='eventId,fingerprint'||
     ![identity.eventId,identity.fingerprint].every(k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k)))
   fail('security-alert-invalid-receipt');
  const {eventId,fingerprint}=identity;
  this.db.exec('BEGIN');
  try{
   const state=this.state();
   if(state.owner!==this.owner)fail('security-alert-stale-writer');
   const receipt=this.db.prepare('SELECT key,fingerprint,created,outcome,bytes FROM receipts WHERE event_id=?').get(eventId);
   let result=null;
   if(receipt){
    const saved=this.get(receipt.key);
    if(!saved||saved.indicator!=='first-seen'||saved.lastEventId!==eventId||
       saved.lastFingerprint!==fingerprint||receipt.fingerprint!==fingerprint||
       saved.firstMs!==receipt.created||receipt.outcome!=='opened'||receipt.bytes!==222||
       saved.epoch>state.epoch)fail('security-alert-corrupt-receipt');
    const epoch=saved.epoch;
    const receiptId=sha(JSON.stringify(['first-seen-receipt',eventId,fingerprint,epoch]));
    result={eventId,receiptId,epoch,outcome:'opened'};
   }
   this.db.exec('COMMIT');
   return result;
  }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
 }
 firstSeenInfo(input,epoch,{lookupOnly=false}={}){
  const record=firstSeenInfoRecord(input,epoch,this.now());
  if(record.instance!==this.instance)fail('security-alert-instance');
  const eventId=record.lastEventId, fingerprint=record.lastFingerprint;
  const receiptId=sha(JSON.stringify(['first-seen-receipt',eventId,fingerprint,epoch]));
  const lookup=()=>{
   const row=this.db.prepare('SELECT key,fingerprint,outcome,created,bytes FROM receipts WHERE event_id=?').get(eventId);
   if(!row)return null;
   if(row.key!==record.key||row.fingerprint!==fingerprint)fail('security-alert-event-conflict');
   const saved=this.get(record.key);
   if(!saved||saved.indicator!=='first-seen'||saved.lastEventId!==eventId||
      saved.lastFingerprint!==fingerprint||saved.firstMs!==row.created||row.outcome!=='opened'||
      row.bytes!==64*3+6+24)fail('security-alert-corrupt-receipt');
   if(saved.epoch!==epoch)fail('security-alert-epoch-context-required');
   return {duplicate:true,eventId,receiptId,epoch,outcome:'opened'};
  };
  if(lookupOnly){
   this.db.exec('BEGIN');
   try{
    if(this.state().owner!==this.owner)fail('security-alert-stale-writer');
    const receipt=lookup();
    this.db.exec('COMMIT');
    return receipt;
   }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
  }
  return this.transaction(()=>{
   const old=lookup();
   if(old)return old;
   if(epoch!==this.state().epoch)fail('security-alert-epoch-context-required');
   if(record.latest.toMs<=this.now()-L.deliveryAgeMs)fail('security-alert-stale-info');
   if(this.get(record.key))fail('security-alert-event-conflict');
   this.put(record);
   const bytes=64*3+6+24;
   this.account('receipts',1,bytes);
   this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(eventId,record.key,record.firstMs,fingerprint,'opened',bytes);
   this.audit({key:record.key,eventId,action:'signal',outcome:'opened',epoch,actor:'system',atMs:record.firstMs});
   return {duplicate:false,eventId,receiptId,epoch,outcome:'opened'};
  });
 }
 deliver(assessment,epoch){const signal=volumeAlertSignal(assessment,epoch);if(signal.instance!==this.instance)fail('security-alert-instance');return this.transaction(()=>{const fingerprint=sha(JSON.stringify(signal)),receipt=this.db.prepare('SELECT key,CASE WHEN length(fingerprint)<=64 THEN fingerprint END fingerprint,CASE WHEN length(outcome)<=32 THEN outcome END outcome FROM receipts WHERE event_id=?').get(signal.eventId);if(receipt){if(receipt.key!==signal.key||typeof receipt.outcome!=='string'||typeof receipt.fingerprint!=='string')fail('security-alert-corrupt-receipt');if(receipt.fingerprint!==fingerprint)fail('security-alert-event-conflict');return {duplicate:true,outcome:receipt.outcome,key:signal.key};}
   let outcome;if(epoch<this.state().epoch||assessment.toMs<this.now()-L.deliveryAgeMs)outcome='stale-input';else{if(epoch>this.state().epoch)fail('security-alert-epoch-context-required');const changed=reduceVolumeAlert(this.get(signal.key),assessment,epoch,this.now());outcome=changed.outcome;this.put(changed.record);}
   const bytes=signal.eventId.length+signal.key.length+fingerprint.length+outcome.length+24;this.account('receipts',1,bytes);this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)').run(signal.eventId,signal.key,this.now(),fingerprint,outcome,bytes);this.audit({key:signal.key,eventId:signal.eventId,action:'signal',outcome,epoch,actor:'system',atMs:this.now()});return {duplicate:false,outcome,key:signal.key};
  });}
 transition(key,action,{revision,untilMs=null}={}){if(action==='notification-queued')fail('security-alert-notification-queue-unavailable');return this.transaction(()=>{const current=this.get(key);if(!current)fail('security-alert-not-found');const next=transitionVolumeAlert(current,action,{revision,untilMs,now:this.now()});this.put(next);this.audit({key,action,revision:next.revision,epoch:next.epoch,actor:'user',atMs:this.now()});return next;});}
 advanceEpoch(epoch){if(!Number.isSafeInteger(epoch)||epoch<1)fail('security-alert-invalid-epoch');return this.transaction(()=>{if(epoch<this.state().epoch)fail('security-alert-epoch-regression');if(epoch===this.state().epoch)return {changed:false};this.audit({action:'advance-epoch',epoch,actor:'system',atMs:this.now()});this.db.prepare('UPDATE state SET epoch=? WHERE id=1').run(epoch);return {changed:true};});}
 unresolved(key,epoch){if(epoch!==this.state().epoch)fail('security-alert-epoch-context-required');const record=this.get(key);return record?volumeAlertBlocksLearning(record,epoch):false;}
 list(input={}){
  const q=normalizeAlertListRequest(input,this.instance),epoch=this.state().epoch;if(q.after&&q.after.epoch!==epoch)fail('security-alert-cursor-expired');
  const params=[q.fromMs,q.toMs],where=['updated>=?','updated<?'];if(q.status!=='all'){where.push('status=?');params.push(q.status);}if(q.after){where.push('(updated,key)<(?,?)');params.push(q.after.updated,q.after.key);}
  // Metadata window only. At most64 payloads decoded, even for sparse filters; no OFFSET or raw ledger reads.
  const rows=this.db.prepare('SELECT key,updated,status FROM alerts WHERE '+where.join(' AND ')+' ORDER BY updated DESC,key DESC LIMIT 65').all(...params),items=[];let scanned=0,last=null;
  for(const row of rows.slice(0,64)){const value=this.get(row.key);if(!value||value.lastMs!==row.updated||value.status!==row.status)fail('security-alert-page-changed');scanned++;last=row;
   if(q.scope&&(value.scope.kind!==q.scope.kind||value.scope.id!==q.scope.id||value.scope.revision!==q.scope.revision)||q.severity!=='all'&&value.severity!==q.severity||q.indicator!=='all'&&value.indicator!==q.indicator)continue;
   items.push(value);if(items.length===q.limit)break;
  }
  if(this.state().epoch!==epoch)fail('security-alert-page-changed');const hasMore=rows.length>scanned;
  return {version:1,items,scanned,hasMore,after:hasMore?{version:1,epoch,updated:last.updated,key:last.key,query:q.query}:null,epoch,retained:this.state().alerts_count,consistency:'live-keyset',timeField:'registration-lastMs',completeTraffic:false};
 }
 auditPage(input={}){
  const q=normalizeAlertAuditRequest(input),rows=this.db.prepare('SELECT id,created,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=1024 THEN payload END payload FROM audit'+(q.before===null?'':' WHERE id<?')+' ORDER BY id DESC LIMIT ?').all(...(q.before===null?[]:[q.before]),q.limit+1),items=[];
  for(const r of rows.slice(0,q.limit)){if(!Number.isSafeInteger(r.id)||r.id<1||typeof r.payload!=='string'||r.actual!==r.bytes||Buffer.byteLength(r.payload)!==r.bytes||sha(r.payload)!==r.hash)fail('security-alert-corrupt-audit');items.push({id:r.id,...validateAlertAudit(JSON.parse(r.payload),r.created)});}
  const hasMore=rows.length>q.limit;return {version:1,items,hasMore,before:hasMore?items.at(-1).id:null,retained:this.state().audit_count,consistency:'append-only-keyset',retentionDays:90};
 }
 prune(){return this.transaction(()=>{let removed=0;for(const [table,id,where,args]of [['alerts','key','status=? AND updated<?',['resolved',this.now()-L.retentionMs]],['receipts','event_id','created<?',[this.now()-L.retentionMs]],['audit','id','created<?',[this.now()-90*86400000]]]){const rows=this.db.prepare('SELECT '+id+' id,bytes FROM '+table+' WHERE '+where+' ORDER BY '+(table==='alerts'?'updated,key':'created,'+id)+' LIMIT 32').all(...args);for(const r of rows)this.db.prepare('DELETE FROM '+table+' WHERE '+id+'=?').run(r.id);this.account(table,-rows.length,-rows.reduce((n,r)=>n+r.bytes,0));removed+=rows.length;}return {removed};});}
 close(){if(!this.closed){this.closed=true;this.db.close();}}
}
