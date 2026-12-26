import {firstSeenHash as hash,validateFirstSeenReceipt} from './security-first-seen-data.js';

export const FIRST_SEEN_NOVELTY_LIMITS=Object.freeze({rows:256,bytes:262144,valueBytes:1024,page:16,ttlMs:86400000});
export const FIRST_SEEN_NOVELTY_SCHEMA='CREATE TABLE novelty_state(id INTEGER PRIMARY KEY CHECK(id=1),rows INTEGER NOT NULL,bytes INTEGER NOT NULL,expired INTEGER NOT NULL);INSERT INTO novelty_state VALUES(1,0,0,0);CREATE TABLE novelty_pending(key TEXT PRIMARY KEY,namespace TEXT NOT NULL REFERENCES namespaces(key),from_ms INTEGER NOT NULL,created_at INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX novelty_age ON novelty_pending(created_at,key);CREATE INDEX novelty_window ON novelty_pending(namespace,from_ms,key);';
const L=FIRST_SEEN_NOVELTY_LIMITS,safe=n=>Number.isSafeInteger(n)&&n>=0,key=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fail=reason=>{throw Object.assign(Error('security-first-seen-novelty-'+reason),{code:'security-first-seen-novelty-'+reason});};
// Caller MUST append
// inside the same transaction as observations, before advancing last_sequence.
// A pending ticket is evidence to assess later, never a novelty/coverage claim.
export class FirstSeenNoveltyQueue{
 constructor({db,sql,state,now}){Object.assign(this,{db,sql,state,now});}
 counts(){const s=this.sql('SELECT rows,bytes,expired FROM novelty_state WHERE id=1').get();if(!s||!Object.values(s).every(safe)||s.rows>L.rows||s.bytes>L.bytes)fail('accounting');return s;}
 check(){
  for(const [table,columns]of [['novelty_state','id,rows,bytes,expired'],['novelty_pending','key,namespace,from_ms,created_at,payload,bytes,hash']])if(this.sql('PRAGMA table_info('+table+')').all().map(r=>r.name).join(',')!==columns)fail('schema');
  for(const [index,columns]of [['novelty_age','created_at,key'],['novelty_window','namespace,from_ms,key']])if(this.sql('PRAGMA index_info('+index+')').all().map(r=>r.name).join(',')!==columns)fail('schema');
  const c=this.counts(),r=this.sql('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM (SELECT bytes FROM novelty_pending LIMIT ?)').get(L.rows+1);if(c.rows!==r.n||c.bytes!==r.bytes)fail('accounting');
 }
 #decode(row){
  if(!row)return null;
  if(!key(row.key)||!key(row.namespace)||!safe(row.from_ms)||row.from_ms%300000||!safe(row.created_at)||row.created_at>this.now()+2000||!safe(row.bytes)||row.bytes>L.valueBytes||row.actual!==row.bytes||typeof row.payload!=='string'||Buffer.byteLength(row.payload)!==row.bytes||hash(row.key+'\n'+row.payload)!==row.hash)fail('corrupt');
  let v;try{v=JSON.parse(row.payload);}catch{fail('corrupt');}
  if(!v||Object.keys(v).sort().join(',')!=='createdAtMs,firstMs,fromMs,generation,key,namespace,sequence,value,version'||v.version!==1||v.key!==row.key||v.namespace!==row.namespace||v.fromMs!==row.from_ms||v.createdAtMs!==row.created_at||!safe(v.generation)||!v.generation||!safe(v.sequence)||!v.sequence||!safe(v.firstMs)||Math.floor(v.firstMs/300000)*300000!==v.fromMs||typeof v.value!=='string'||!v.value||v.value.length>253||!(/^[a-zA-Z0-9_.-]+$/).test(v.value)||v.key!==hash(JSON.stringify([v.generation,v.sequence,v.namespace,v.value,v.firstMs])))fail('corrupt');
  const s=this.state();if(v.generation>s.generation||v.sequence>s.last_sequence+1)fail('corrupt');return v;
 }
 #get(k){return this.#decode(this.sql('SELECT key,namespace,from_ms,created_at,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM novelty_pending WHERE key=?').get(L.valueBytes,k));}
 get(k){if(!key(k))fail('input');return this.#get(k);}
 append(receipt,{cancelled=()=>false,admit=()=>true}={}){
  if(!this.db.isTransaction)fail('transaction-required');
  if(typeof cancelled!=='function'||typeof admit!=='function')fail('input');
  validateFirstSeenReceipt(receipt,receipt?.sequence);const s=this.state();
  if(receipt.receiptState!=='available'||!receipt.copies||receipt.generation!==s.generation||receipt.sequence!==s.last_sequence+1)fail('conflict');
  let added=0;
  for(const r of receipt.results){
   if(cancelled())fail('cancelled');
   if(r.state!=='first-recorded')continue;
   // Expired positive history must not be relabelled as a new unknown value.
   if(r.priorObservation!=='unknown')continue;
   const fromMs=Math.floor(r.firstMs/300000)*300000;
   if(admit(r.namespace,fromMs)!==true)continue;
   if(r.firstMs<this.now()-120000||r.firstMs>this.now()+2000)fail('admission-expired');
   if(!receipt.copies.windows.some(w=>w.namespace===r.namespace&&w.fromMs===fromMs&&w.represented>0))fail('copy-mismatch');
   const k=hash(JSON.stringify([s.generation,receipt.sequence,r.namespace,r.value,r.firstMs]));
   if(this.#get(k))continue;
   const v={version:1,key:k,namespace:r.namespace,value:r.value,firstMs:r.firstMs,fromMs,generation:s.generation,sequence:receipt.sequence,createdAtMs:this.now()},payload=JSON.stringify(v),bytes=Buffer.byteLength(payload),c=this.counts();
   if(bytes>L.valueBytes||c.rows>=L.rows||c.bytes+bytes>L.bytes)fail('budget');
   this.sql('INSERT INTO novelty_pending VALUES(?,?,?,?,?,?,?)').run(k,v.namespace,fromMs,v.createdAtMs,payload,bytes,hash(k+'\n'+payload));
   this.sql('UPDATE novelty_state SET rows=rows+1,bytes=bytes+? WHERE id=1').run(bytes);added++;
  }
  if(cancelled())fail('cancelled');return {added,...this.counts(),eligibleForAlert:false,firstEver:false};
 }
 page({after=null,limit=L.page}={}){
  if(after!==null&&!key(after)||!Number.isInteger(limit)||limit<1||limit>L.page)fail('input');
  const rows=this.sql('SELECT key,namespace,from_ms,created_at,bytes,hash,octet_length(payload) actual,CASE WHEN octet_length(payload)<=? THEN payload END payload FROM novelty_pending WHERE key>? ORDER BY key LIMIT ?').all(L.valueBytes,after??'',limit+1),items=rows.slice(0,limit).map(r=>this.#decode(r)),hasMore=rows.length>limit;
  return {items:items.map(v=>({...v,state:v.generation!==this.state().generation?'interrupted-pending':this.now()>=v.createdAtMs+L.ttlMs?'expired-pending':'pending-assessment'})),after:hasMore?items.at(-1).key:null,hasMore,eligibleForAlert:false,firstEver:false};
 }
 retire(ticket){
  if(!this.db.isTransaction)fail('transaction-required');
  const current=this.#get(ticket?.key);
  if(!current||JSON.stringify(current)!==JSON.stringify(ticket))fail('conflict');
  const row=this.sql('DELETE FROM novelty_pending WHERE key=? RETURNING bytes').get(ticket.key);
  if(!row||!safe(row.bytes)||row.bytes>L.valueBytes)fail('corrupt');
  this.sql('UPDATE novelty_state SET rows=rows-1,bytes=bytes-? WHERE id=1').run(row.bytes);
  this.counts();
 }
 prune(){
  if(!this.db.isTransaction)fail('transaction-required');
  const rows=this.sql('SELECT key,bytes FROM novelty_pending INDEXED BY novelty_age WHERE created_at<=? ORDER BY created_at,key LIMIT ?').all(this.now()-L.ttlMs,L.page);
  for(const row of rows){const v=this.#get(row.key);if(!v||v.createdAtMs+L.ttlMs>this.now())fail('corrupt');this.sql('DELETE FROM novelty_pending WHERE key=?').run(row.key);}
  const bytes=rows.reduce((n,r)=>n+r.bytes,0),c=this.counts();if(c.expired>Number.MAX_SAFE_INTEGER-rows.length)fail('accounting');
  this.sql('UPDATE novelty_state SET rows=rows-?,bytes=bytes-?,expired=expired+? WHERE id=1').run(rows.length,bytes,rows.length);this.counts();return {expired:rows.length,eligibleForAlert:false};
 }
}
