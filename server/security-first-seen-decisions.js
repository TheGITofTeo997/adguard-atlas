import {firstSeenHash as hash,normalizeFirstSeenNamespace} from './security-first-seen-data.js';

export const FIRST_SEEN_DECISION_LIMITS=Object.freeze({rows:128,bytes:524288,valueBytes:4096,page:16,deliveryTtlMs:86400000});
// Schema 7 shares the worker-owned First Seen database. The runtime owns delivery.
export const FIRST_SEEN_DECISION_SCHEMA='CREATE TABLE novelty_decision_state(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL,bytes INTEGER NOT NULL);INSERT INTO novelty_decision_state VALUES(1,0,0);CREATE TABLE novelty_decisions(id TEXT PRIMARY KEY,namespace TEXT NOT NULL REFERENCES namespaces(key),updated INTEGER NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX novelty_decision_age ON novelty_decisions(status,updated,id);CREATE INDEX novelty_decision_namespace ON novelty_decisions(namespace,id);';
const L=FIRST_SEEN_DECISION_LIMITS,safe=n=>Number.isSafeInteger(n)&&n>=0,time=n=>safe(n)&&n<8.64e15,key=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),exact=(v,fields)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===fields.split(' ').sort().join(',');
const fail=reason=>{throw Object.assign(Error('security-first-seen-decision-'+reason),{code:'security-first-seen-decision-'+reason});};
export function validateFirstSeenDecisionEvidence(e){
 if(!exact(e,'version ticketKey instance namespace value firstMs fromMs toMs generation observationSequence atSequence sealFingerprint baselineFromMs baselineToMs observedWindows requiredWindows coverage completeTraffic firstEver id revision')||e.version!==1||!key(e.ticketKey)||!key(e.id)||!key(e.revision)||!key(e.sealFingerprint)||!time(e.firstMs)||!time(e.fromMs)||!time(e.toMs)||e.fromMs%300000||e.toMs!==e.fromMs+300000||e.firstMs<e.fromMs||e.firstMs>=e.toMs||!safe(e.generation)||!e.generation||!safe(e.observationSequence)||!e.observationSequence||!safe(e.atSequence)||e.atSequence<e.observationSequence||!time(e.baselineFromMs)||e.baselineFromMs%300000||e.baselineToMs!==e.fromMs||e.requiredWindows!==2016||!safe(e.observedWindows)||e.observedWindows<2016||e.observedWindows>25920||e.fromMs-e.baselineFromMs!==e.observedWindows*300000||e.coverage!=='captured-passive-cursor-windows'||e.completeTraffic!==false||e.firstEver!==false||typeof e.value!=='string'||!e.value||e.value.length>253||!(/^[a-zA-Z0-9_.-]+$/).test(e.value))fail('evidence');
 let ns;try{ns=normalizeFirstSeenNamespace(e.namespace);}catch{fail('evidence');}if(ns.config.instance!==e.instance)fail('evidence');
 const core={version:1,ticketKey:e.ticketKey,instance:e.instance,namespace:ns.config,value:e.value,firstMs:e.firstMs,fromMs:e.fromMs,toMs:e.toMs,generation:e.generation,observationSequence:e.observationSequence,atSequence:e.atSequence,sealFingerprint:e.sealFingerprint,baselineFromMs:e.baselineFromMs,baselineToMs:e.baselineToMs,observedWindows:e.observedWindows,requiredWindows:e.requiredWindows,coverage:e.coverage,completeTraffic:false,firstEver:false};
 if(e.id!==hash(JSON.stringify(['first-seen-info',1,e.ticketKey]))||e.revision!==hash(JSON.stringify(core)))fail('evidence');
 return {...core,id:e.id,revision:e.revision};
}
const reasons=new Set(['source-interrupted','observation-superseded','window-unavailable','baseline-unavailable','delivery-expired','delivery-stale','delivery-history-incomplete']);
export class FirstSeenDecisionJournal{
 constructor({db,sql,state,now,retentionDays=28}){if(!Number.isInteger(retentionDays)||retentionDays<1||retentionDays>90)fail('settings');Object.assign(this,{db,sql,state,now,retentionDays});}
 counts(){const s=this.sql('SELECT rows,bytes FROM novelty_decision_state WHERE id=1').get();if(!s||!safe(s.rows)||!safe(s.bytes)||s.rows>L.rows||s.bytes>L.bytes)fail('accounting');return s;}
 check(){
  for(const [table,cols]of [['novelty_decision_state','id,rows,bytes'],['novelty_decisions','id,namespace,updated,status,payload,bytes,hash']])if(this.sql('PRAGMA table_info('+table+')').all().map(r=>r.name).join(',')!==cols)fail('schema');
  for(const [name,cols]of [['novelty_decision_age','status,updated,id'],['novelty_decision_namespace','namespace,id']])if(this.sql('PRAGMA index_info('+name+')').all().map(r=>r.name).join(',')!==cols)fail('schema');
  const c=this.counts(),r=this.sql('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM (SELECT bytes FROM novelty_decisions LIMIT ?)').get(L.rows+1);if(r.n!==c.rows||r.bytes!==c.bytes)fail('accounting');
 }
 #transaction(){if(!this.db.isTransaction)fail('transaction-required');const s=this.state();if(!safe(s.generation)||!s.generation||!safe(s.last_sequence)||!time(this.now()))fail('context');return s;}
 #decode(row){
  if(!row)return null;
  if(!key(row.id)||!key(row.namespace)||!time(row.updated)||!safe(row.bytes)||row.bytes>L.valueBytes||typeof row.payload!=='string'||row.actual!==row.bytes||Buffer.byteLength(row.payload)!==row.bytes||row.hash!==hash(row.id+'\n'+row.payload))fail('corrupt');
  let v;try{v=JSON.parse(row.payload);}catch{fail('corrupt');}
  if(!exact(v,'version id revision status preparedAtMs updatedAtMs evidence outcome reason')||v.version!==1||v.id!==row.id||v.updatedAtMs!==row.updated||v.status!==row.status||!safe(v.revision)||v.revision<1||!time(v.preparedAtMs)||!time(v.updatedAtMs)||v.updatedAtMs<v.preparedAtMs||v.updatedAtMs>this.now()+2000)fail('corrupt');
  const e=validateFirstSeenDecisionEvidence(v.evidence);if(e.id!==v.id||normalizeFirstSeenNamespace(e.namespace).key!==row.namespace)fail('corrupt');
  if(v.status==='prepared'){if(v.outcome!==null||v.reason!==null||v.revision!==1)fail('corrupt');}
  else if(v.status==='delivered'){if(!exact(v.outcome,'eventId receiptId epoch outcome')||v.outcome.eventId!==v.id||!key(v.outcome.receiptId)||!safe(v.outcome.epoch)||!v.outcome.epoch||!['opened','aggregated','reopened','duplicate'].includes(v.outcome.outcome)||v.reason!==null||v.revision!==2)fail('corrupt');}
  else if(v.status==='invalidated'){if(!reasons.has(v.reason)||v.outcome!==null||v.revision!==2)fail('corrupt');}
  else fail('corrupt');return v;
 }
 get(id){if(!key(id))fail('input');return this.#decode(this.sql('SELECT id,namespace,updated,status,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM novelty_decisions WHERE id=?').get(L.valueBytes,id));}
 #put(v,old=null){
  this.#transaction();const payload=JSON.stringify(v),bytes=Buffer.byteLength(payload),c=this.counts(),prior=old?this.sql('SELECT bytes FROM novelty_decisions WHERE id=?').get(old.id):null;
  if(old&&(!prior||!safe(prior.bytes)||prior.bytes>L.valueBytes))fail('corrupt');const oldBytes=prior?.bytes??0;
  if(old&&this.now()<old.updatedAtMs)fail('clock-regression');
  if(bytes>L.valueBytes||c.rows+(old?0:1)>L.rows||c.bytes+bytes-oldBytes>L.bytes)fail('budget');
  this.sql('INSERT INTO novelty_decisions VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,status=excluded.status,payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash').run(v.id,normalizeFirstSeenNamespace(v.evidence.namespace).key,v.updatedAtMs,v.status,payload,bytes,hash(v.id+'\n'+payload));
  this.sql('UPDATE novelty_decision_state SET rows=rows+?,bytes=bytes+? WHERE id=1').run(old?0:1,bytes-oldBytes);
 }
 prepare(input,{cancelled=()=>false}={}){
  const s=this.#transaction(),e=validateFirstSeenDecisionEvidence(input);if(typeof cancelled!=='function')fail('input');if(cancelled())fail('cancelled');
  if(e.generation!==s.generation||e.atSequence!==s.last_sequence||this.now()<e.toMs+120000)fail('conflict');
  const old=this.get(e.id);if(old){
   // Never rewrite the frozen delivery payload after an unknown external ACK.
   const logical=v=>JSON.stringify({...v,atSequence:0,revision:null});if(logical(old.evidence)!==logical(e))fail('conflict');if(cancelled())fail('cancelled');return {...old,duplicate:true};
  }
  const v={version:1,id:e.id,revision:1,status:'prepared',preparedAtMs:this.now(),updatedAtMs:this.now(),evidence:e,outcome:null,reason:null};this.#put(v);if(cancelled())fail('cancelled');return {...v,duplicate:false};
 }
 // Only a trusted provider's actual receipt may reach this method. Its shape
 // alone is not proof of delivery; no user-supplied ACK or network send here.
 // Receipt reconciliation only records a past commit. It never gives
 // permission to publish the old observation under a new generation.
 reconcileReceipt(id,{revision,outcome}){
  const state=this.#transaction(),old=this.get(id);
  if(!old||revision!==1||old.evidence.generation>state.generation||
     old.evidence.observationSequence>state.last_sequence)fail('conflict');
  if(!exact(outcome,'eventId receiptId epoch outcome')||outcome.eventId!==id||
     outcome.outcome!=='opened'||!safe(outcome.epoch)||!outcome.epoch||
     outcome.receiptId!==hash(JSON.stringify(['first-seen-receipt',id,old.evidence.revision,outcome.epoch])))
   fail('receipt');
  if(old.status==='delivered')return this.acknowledge(id,{revision,outcome});
  if(old.status!=='prepared'||old.revision!==revision)fail('conflict');
  const saved={...old,status:'delivered',revision:2,updatedAtMs:this.now(),
   outcome:{eventId:id,receiptId:outcome.receiptId,epoch:outcome.epoch,outcome:'opened'}};
  this.#put(saved,old);
  return {...saved,duplicate:false};
 }
 acknowledge(id,{revision,outcome}){
  this.#transaction();const old=this.get(id);if(!old)fail('not-recorded');
  if(!exact(outcome,'eventId receiptId epoch outcome')||outcome.eventId!==id||!key(outcome.receiptId)||!safe(outcome.epoch)||!outcome.epoch||!['opened','aggregated','reopened','duplicate'].includes(outcome.outcome))fail('receipt');
  const receipt={eventId:outcome.eventId,receiptId:outcome.receiptId,epoch:outcome.epoch,outcome:outcome.outcome};
  if(old.status==='delivered'){if(JSON.stringify(old.outcome)!==JSON.stringify(receipt))fail('conflict');return {...old,duplicate:true};}
  if(old.status!=='prepared'||revision!==old.revision||old.evidence.generation!==this.state().generation||this.now()>=old.preparedAtMs+L.deliveryTtlMs)fail('conflict');
  const v={...old,status:'delivered',revision:2,updatedAtMs:this.now(),outcome:{eventId:outcome.eventId,receiptId:outcome.receiptId,epoch:outcome.epoch,outcome:outcome.outcome}};this.#put(v,old);return {...v,duplicate:false};
 }
 invalidate(id,{revision,reason}){
  this.#transaction();if(!reasons.has(reason))fail('input');const old=this.get(id);if(!old)fail('not-recorded');if(old.status==='invalidated'&&old.reason===reason)return {...old,duplicate:true};if(old.status!=='prepared'||old.revision!==revision)fail('conflict');const v={...old,status:'invalidated',revision:2,updatedAtMs:this.now(),reason};this.#put(v,old);return {...v,duplicate:false};
 }
 // Under pressure, the destination owns the durable incident and receipt.
 // Release a single terminal payload only after its source ticket is gone.
 releaseDelivered(){
  this.#transaction();
  const c=this.counts();
  if(c.rows<L.rows&&c.bytes+L.valueBytes<=L.bytes)return {state:'available'};
  const candidates=this.sql("SELECT id,bytes FROM novelty_decisions INDEXED BY novelty_decision_age WHERE status='delivered' ORDER BY updated,id LIMIT ?").all(L.page);
  for(const row of candidates){
   const saved=this.get(row.id);
   if(saved?.status!=='delivered'||!safe(row.bytes)||row.bytes>L.valueBytes)
    fail('corrupt');
   if(this.sql('SELECT 1 FROM novelty_pending WHERE key=?').get(saved.evidence.ticketKey))continue;
   this.sql("DELETE FROM novelty_decisions WHERE id=? AND status='delivered'").run(row.id);
   this.sql('UPDATE novelty_decision_state SET rows=rows-1,bytes=bytes-? WHERE id=1').run(row.bytes);
   this.counts();
   return {state:'released',id:row.id};
  }
  return {state:'saturated'};
 }
 prune(){
  this.#transaction();let removed=0;for(const status of ['delivered','invalidated']){
   const rows=this.sql('SELECT id,bytes FROM novelty_decisions INDEXED BY novelty_decision_age WHERE status=? AND updated<? ORDER BY updated,id LIMIT ?').all(status,this.now()-this.retentionDays*86400000,L.page-removed);
   for(const row of rows){const v=this.get(row.id);if(v.status!==status)fail('corrupt');this.sql('DELETE FROM novelty_decisions WHERE id=?').run(row.id);this.sql('UPDATE novelty_decision_state SET rows=rows-1,bytes=bytes-? WHERE id=1').run(row.bytes);removed++;}if(removed===L.page)break;
  }this.counts();return {removed};
 }
}
