import {BehaviorRegistry} from './security-behavior-registry.js';
import {updateBehaviorProfile} from './security-behavior.js';
import {DatabaseSync} from 'node:sqlite';
import {securityGapIdentity} from './security-core-gap.js';
import {recoveryRevision} from './security-core-recovery.js';
import crypto from 'node:crypto';
import {normalizeClientInstance} from './client-identity.js';
import {SecurityAggregationBucket} from './security-aggregation.js';
import {normalizeVolumeRule,normalizeSecurityVolumeScope,securityVolumeContext,validateSecurityVolumeBaseline,assessSecurityVolume,learnSecurityVolume} from './security-volume.js';
import {segmentReceiptsContain} from './segment-history-receipts.js';

export const SECURITY_CORE_LIMITS=Object.freeze({databaseBytes:33554432,hot:2,checkpointBytes:262144,baselineRows:12288,baselineBytes:8388608,continuityRows:2048,continuityBytes:2097152,evaluationRows:1024,evaluationBytes:2097152,valueBytes:4096,retentionMs:28*86400000,latenessMs:120000});
const L=SECURITY_CORE_LIMITS,APP=0x41545343,hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});},integer=n=>Number.isSafeInteger(n)&&n>=0;
function coveredBucket(bucket,state){
 const gap=state.uncertain_from!==null&&state.uncertain_from<bucket.toMs&&state.uncertain_to>bucket.fromMs;
 return gap?{...bucket,coverage:'gapped'}:bucket;
}
const scopeKey=s=>JSON.stringify(s.kind==='segment'?[s.kind,s.id,s.revision]:[s.kind,s.id]);
const tables={baselines:[L.baselineRows,L.baselineBytes],continuity:[L.continuityRows,L.continuityBytes],evaluations:[L.evaluationRows,L.evaluationBytes]};
// Isolated worker-owned primitive. Not constructed by runtime; never migrate or read M0/raw data.
export class SecurityCoreStore{
 #evaluationCache=null;
 constructor(file,instance,{now=Date.now,owner=crypto.randomUUID(),bucketMinutes=5,storageHealth=null,behavior=false}={}){
  normalizeClientInstance(instance);normalizeVolumeRule({bucketMinutes});if(bucketMinutes<5)fail('security-core-window-budget');if(typeof owner!=='string'||!owner||owner.length>128)fail('security-core-invalid-owner');
  Object.assign(this,{instance,owner,now,bucketMinutes,width:bucketMinutes*60000,storageHealth});storageHealth?.assertWritable();this.db=new DatabaseSync(file);
  try{
   this.db.exec('PRAGMA busy_timeout=0;PRAGMA synchronous=FULL;PRAGMA foreign_keys=ON');
   const version=this.db.prepare('PRAGMA user_version').get().user_version,app=this.db.prepare('PRAGMA application_id').get().application_id;
   if(version===0){
    if(app!==0||this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n)fail('security-core-schema');
    this.db.exec('PRAGMA journal_mode=DELETE;BEGIN IMMEDIATE');
    try{
     this.db.exec('CREATE TABLE state(id INTEGER PRIMARY KEY CHECK(id=1),instance TEXT NOT NULL,owner TEXT NOT NULL,bucket_minutes INTEGER NOT NULL,epoch INTEGER NOT NULL,ticket_next INTEGER NOT NULL,last_flush INTEGER NOT NULL,closed_at INTEGER,last_evaluation INTEGER NOT NULL,uncertain_from INTEGER,uncertain_to INTEGER,baselines_count INTEGER NOT NULL,baselines_bytes INTEGER NOT NULL,continuity_count INTEGER NOT NULL,continuity_bytes INTEGER NOT NULL,evaluations_count INTEGER NOT NULL,evaluations_bytes INTEGER NOT NULL);'+
      'CREATE TABLE hot(from_ms INTEGER PRIMARY KEY,sequence INTEGER NOT NULL,pending INTEGER NOT NULL,incomplete INTEGER NOT NULL,finalized INTEGER NOT NULL,consumed INTEGER NOT NULL,coverage TEXT NOT NULL,collector TEXT NOT NULL,payload TEXT,bytes INTEGER NOT NULL,hash TEXT);'+
      'CREATE TABLE baselines(key TEXT PRIMARY KEY,epoch INTEGER NOT NULL,updated INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX baselines_age ON baselines(epoch,updated,key);'+
      'CREATE TABLE continuity(key TEXT PRIMARY KEY,epoch INTEGER NOT NULL,updated INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL);CREATE INDEX continuity_age ON continuity(epoch,updated,key);'+
      'CREATE TABLE evaluations(key TEXT PRIMARY KEY,from_ms INTEGER NOT NULL REFERENCES hot(from_ms) ON DELETE CASCADE,scope TEXT NOT NULL,rule TEXT NOT NULL,epoch INTEGER NOT NULL,payload TEXT NOT NULL,bytes INTEGER NOT NULL,hash TEXT NOT NULL,UNIQUE(from_ms,scope,rule,epoch));CREATE INDEX evaluations_bucket ON evaluations(from_ms,rule,epoch);PRAGMA application_id='+APP+';PRAGMA user_version=1;');
     this.db.prepare('INSERT INTO state VALUES(1,?,?,?,?,1,?,NULL,0,NULL,NULL,0,0,0,0,0,0)').run(instance,owner,bucketMinutes,1,now());this.db.exec('COMMIT');
    }catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}
   }else if(![1,2].includes(version)||app!==APP)fail('security-core-schema');
   const schema={state:'id,instance,owner,bucket_minutes,epoch,ticket_next,last_flush,closed_at,last_evaluation,uncertain_from,uncertain_to,baselines_count,baselines_bytes,continuity_count,continuity_bytes,evaluations_count,evaluations_bytes',hot:'from_ms,sequence,pending,incomplete,finalized,consumed,coverage,collector,payload,bytes,hash',baselines:'key,epoch,updated,payload,bytes,hash',continuity:'key,epoch,updated,payload,bytes,hash',evaluations:'key,from_ms,scope,rule,epoch,payload,bytes,hash'};
   for(const [name,columns]of Object.entries(schema))if(this.db.prepare('PRAGMA table_info('+name+')').all().map(r=>r.name).join(',')!==columns)fail('security-core-schema');
   const state=this.state();if(state.instance!==instance||state.bucket_minutes!==bucketMinutes)fail('security-core-instance-or-window');
   if(!['epoch','ticket_next','last_flush','last_evaluation',...Object.keys(tables).flatMap(t=>[t+'_count',t+'_bytes'])].every(k=>integer(state[k]))||state.epoch<1||state.ticket_next<1||now()<state.last_flush)fail('security-core-corrupt-state-or-clock');
   if(this.db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')fail('security-core-journal');
   this.db.exec('PRAGMA journal_size_limit=0');const size=this.db.prepare('PRAGMA page_size').get().page_size;this.db.exec('PRAGMA max_page_count='+Math.floor(L.databaseBytes/size));
   if(this.db.prepare('PRAGMA page_count').get().page_count*size>L.databaseBytes||this.db.prepare('SELECT count(*) n FROM hot').get().n>L.hot)fail('security-core-database-budget');
   for(const [table,[countLimit,byteLimit]]of Object.entries(tables)){const stats=this.db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM (SELECT bytes FROM '+table+' LIMIT ?)').get(countLimit+1);if(stats.n!==state[table+'_count']||stats.bytes!==state[table+'_bytes']||stats.n>countLimit||stats.bytes>byteLimit)fail('security-core-corrupt-accounting');}
   this.transaction(()=>{
    this.behavior=new BehaviorRegistry(this,version,behavior);
    const old=this.state();if(old.owner!==owner){const from=Math.floor((old.closed_at??old.last_flush)/this.width)*this.width,to=(Math.floor(now()/this.width)+1)*this.width;this.lossInside(from,to);this.db.exec('UPDATE hot SET pending=0,incomplete=1 WHERE pending=1');}
    this.db.prepare('UPDATE state SET owner=?,last_flush=?,closed_at=NULL WHERE id=1').run(owner,now());
   },false);
  }catch(error){this.db.close();throw error;}
 }
 state(){return this.db.prepare('SELECT * FROM state WHERE id=1').get();}
 prepareGap(from,{expectedRevision}={}){this.range(from);return this.transaction(()=>{
  const row=this.db.prepare("SELECT from_ms,sequence,CASE WHEN length(hash)>64 THEN '' ELSE hash END hash,pending,incomplete,finalized,consumed FROM hot WHERE from_ms=?").get(from);
  if(expectedRevision!==undefined&&(!row||expectedRevision!==recoveryRevision(this,row,this.state())))fail('security-core-recovery-conflict');
  if(!row||!row.pending&&!row.incomplete||this.now()<from+this.width+L.latenessMs)fail('security-core-gap-not-eligible');
  // Loss is durable before audit or consumption; never generate evaluations or a zero snapshot here.
  this.lossInside(from,from+this.width);this.#evaluationCache=null;
  const ticket={version:1,instance:this.instance,fromMs:from,toMs:from+this.width,sequence:row.sequence,checkpointHash:row.hash,epoch:this.state().epoch};securityGapIdentity(ticket);return ticket;
 });}
 acknowledgeGap(ticket,receipt){const identity=securityGapIdentity(ticket);if(ticket.instance!==this.instance||ticket.toMs-ticket.fromMs!==this.width||this.now()<ticket.toMs+L.latenessMs||receipt?.recorded!==true||receipt.eventId!==identity.eventId||receipt.fingerprint!==identity.fingerprint||receipt.epoch!==ticket.epoch)fail('security-core-gap-receipt-required');return this.transaction(()=>{
  const row=this.db.prepare("SELECT sequence,CASE WHEN length(hash)>64 THEN '' ELSE hash END hash,pending,incomplete FROM hot WHERE from_ms=?").get(ticket.fromMs),state=this.state();
  if(!row||!row.incomplete||row.pending||row.sequence!==ticket.sequence||row.hash!==ticket.checkpointHash||state.epoch!==ticket.epoch||state.uncertain_from===null||state.uncertain_from>ticket.fromMs||state.uncertain_to<ticket.toMs)fail('security-core-gap-context-changed');
  this.db.prepare('UPDATE hot SET consumed=1 WHERE from_ms=?').run(ticket.fromMs);return {recovered:true,eventId:identity.eventId,fromMs:ticket.fromMs,coverage:'gapped',evaluated:false};
 });}
 transaction(action,fence=true){this.storageHealth?.assertWritable();this.db.exec('BEGIN IMMEDIATE');try{if(fence&&this.state().owner!==this.owner)fail('security-core-stale-writer');const value=action();this.db.exec('COMMIT');this.storageHealth?.invalidate?.();return value;}catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}}
 range(from){if(!integer(from)||from%this.width||from>Math.floor(this.now()/this.width)*this.width)fail('security-core-bucket-range');return from;}
 reserveTickets(){return this.transaction(()=>{const first=this.state().ticket_next,last=first+65535;if(!integer(first)||first<1||!Number.isSafeInteger(last+1))fail('security-core-ticket-budget');this.db.prepare('UPDATE state SET ticket_next=? WHERE id=1').run(last+1);return {first,last};});}
 hotRow(from){const row=this.db.prepare('SELECT from_ms,sequence,pending,incomplete,finalized,consumed,coverage,collector,bytes,hash,CASE WHEN octet_length(payload)<=? THEN payload END payload,octet_length(payload) actual_bytes FROM hot WHERE from_ms=?').get(L.checkpointBytes,from);if(row&&(row.actual_bytes===null?row.bytes!==0||row.sequence!==0||row.hash!==null:row.payload===null||row.actual_bytes!==row.bytes||row.bytes>L.checkpointBytes))fail('security-core-corrupt-checkpoint');return row;}
 decodeHot(raw){if(!raw?.payload||raw.bytes!==raw.actual_bytes||raw.bytes>L.checkpointBytes||Buffer.byteLength(raw.payload)!==raw.bytes||hash(raw.from_ms+'\n'+raw.payload)!==raw.hash)fail('security-core-corrupt-checkpoint');const b=SecurityAggregationBucket.restore(JSON.parse(raw.payload));if(b.instance!==this.instance||b.fromMs!==raw.from_ms||b.bucketMinutes!==this.bucketMinutes||b.mode!=='live')fail('security-core-corrupt-checkpoint');return b;}
 readHot(from){this.range(from);let raw;this.db.exec('BEGIN');try{raw=this.hotRow(from);this.db.exec('COMMIT');}catch(error){if(this.db.isTransaction)this.db.exec('ROLLBACK');throw error;}if(!raw)return null;return {...raw,payload:undefined,checkpoint:raw.payload?this.decodeHot(raw).checkpoint():null};}
 begin(from,sequence){this.range(from);if(!integer(sequence)||sequence<1||from<Math.floor(this.now()/this.width)*this.width-this.width)fail('security-core-invalid-sequence');return this.transaction(()=>{
  let old=this.hotRow(from);if(!old){if(this.db.prepare('SELECT count(*) n FROM hot').get().n>=L.hot)fail('security-core-hot-budget');this.db.prepare("INSERT INTO hot VALUES(?,0,0,0,0,0,\'unknown\',\'degraded\',NULL,0,NULL)").run(from);old=this.hotRow(from);}
  if(old.incomplete||old.finalized||sequence!==old.sequence+1)fail('security-core-invalid-sequence');this.db.prepare('UPDATE hot SET pending=1 WHERE from_ms=?').run(from);this.db.prepare('UPDATE state SET last_flush=? WHERE id=1').run(this.now());return {sequence};
 });}
 writeHot(sequence,value){
  const bucket=SecurityAggregationBucket.restore(value),from=this.range(bucket.fromMs);if(bucket.instance!==this.instance||bucket.bucketMinutes!==this.bucketMinutes||bucket.mode!=='live'||bucket.incomplete)fail('security-core-invalid-checkpoint');
  const payload=JSON.stringify(bucket.checkpoint()),bytes=Buffer.byteLength(payload),digest=hash(from+'\n'+payload);if(bytes>L.checkpointBytes)fail('security-core-checkpoint-budget');
  return this.transaction(()=>{
   const old=this.hotRow(from);if(!old||old.incomplete)fail('security-core-not-pending');if(sequence===old.sequence){if(old.hash!==digest)fail('security-core-sequence-conflict');return {duplicate:true};}if(old.finalized)fail('security-core-not-pending');
   if(!old.pending||sequence!==old.sequence+1)fail('security-core-not-pending');
   const state=this.state();if(bucket.receipts.some(([,last])=>last>=state.ticket_next))fail('security-core-ticket-unreserved');
   if(old.payload){const prior=this.decodeHot(old);if(!segmentReceiptsContain(bucket.receipts,prior.receipts))fail('security-core-receipt-regression');for(const [k,r]of prior.rows){const n=bucket.rows.get(k);if(!n||['queries','blockedObserved','unknownFiltering','nxdomainObserved','unknownStatus','unknownDomains'].some(f=>n[f]<r[f])||n.types.some((v,i)=>v<r.types[i])||n.registers.some((v,i)=>v<r.registers[i]))fail('security-core-counter-regression');}if(bucket.unassociableSources<prior.unassociableSources||bucket.unavailableSegments<prior.unavailableSegments)fail('security-core-counter-regression');}
   for(const other of this.db.prepare('SELECT from_ms FROM hot WHERE from_ms!=?').all(from)){const raw=this.hotRow(other.from_ms);if(!raw.payload)continue;const ranges=this.decodeHot(raw).receipts;let i=0,j=0;while(i<bucket.receipts.length&&j<ranges.length){if(bucket.receipts[i][1]<ranges[j][0])i++;else if(ranges[j][1]<bucket.receipts[i][0])j++;else fail('security-core-cross-bucket-ticket');}}
   this.db.prepare('UPDATE hot SET sequence=?,pending=0,payload=?,bytes=?,hash=? WHERE from_ms=?').run(sequence,payload,bytes,digest,from);this.db.prepare('UPDATE state SET last_flush=? WHERE id=1').run(this.now());return {duplicate:false,sequence};
  });
 }
 lossInside(from,to){const state=this.state(),affected=state.uncertain_from===null?from:from<state.uncertain_from?from:to>state.uncertain_to?state.uncertain_to:null,epoch=affected!==null&&affected<state.last_evaluation?state.epoch+1:state.epoch;if(!Number.isSafeInteger(epoch))fail('security-core-epoch-budget');this.db.prepare('UPDATE state SET uncertain_from=?,uncertain_to=?,epoch=? WHERE id=1').run(Math.min(state.uncertain_from??from,from),Math.max(state.uncertain_to??to,to),epoch);this.db.prepare('UPDATE hot SET incomplete=1,pending=0 WHERE from_ms<? AND from_ms+?>?').run(to,this.width,from);}
 noteLoss(from,to){if(!integer(from)||!integer(to)||from%this.width||to%this.width||from>=to||to>(Math.floor(this.now()/this.width)+1)*this.width)fail('security-core-invalid-loss');return this.transaction(()=>this.lossInside(from,to));}
 finalize(from,{coverage,collector}={}){this.range(from);if(!['observed','gapped','unknown'].includes(coverage)||!['ready','degraded','offline'].includes(collector))fail('security-core-quality-required');return this.transaction(()=>{const r=this.hotRow(from);if(!r?.payload||r.pending||r.incomplete||this.now()<from+this.width+L.latenessMs)fail('security-core-not-finalizable');if(r.finalized&&(r.coverage!==coverage||r.collector!==collector))fail('security-core-quality-conflict');this.decodeHot(r);this.db.prepare('UPDATE hot SET finalized=1,coverage=?,collector=? WHERE from_ms=?').run(coverage,collector,from);return {finalized:true};});}
 valueRow(table,key){if(!Object.hasOwn(tables,table))fail('security-core-invalid-table');return this.db.prepare('SELECT key,epoch,bytes,hash,CASE WHEN octet_length(payload)<=? THEN payload END payload,octet_length(payload) actual_bytes FROM '+table+' WHERE key=?').get(L.valueBytes,key);}
 decodeValue(raw,key){if(!raw||typeof raw.payload!=='string'||raw.bytes!==raw.actual_bytes||raw.bytes>L.valueBytes||Buffer.byteLength(raw.payload)!==raw.bytes||hash(key+'\n'+raw.payload)!==raw.hash)fail('security-core-corrupt-value');return JSON.parse(raw.payload);}
 putValue(table,key,value,extra={}){
  if(!this.db.isTransaction||!Object.hasOwn(tables,table))fail('security-core-transaction-required');
  const payload=JSON.stringify(value),bytes=Buffer.byteLength(payload),state=this.state(),old=this.db.prepare('SELECT bytes FROM '+table+' WHERE key=?').get(key),[maxRows,maxBytes]=tables[table];
  if(bytes>L.valueBytes||state[table+'_count']+(old?0:1)>maxRows||state[table+'_bytes']+bytes-(old?.bytes??0)>maxBytes)fail('security-core-value-budget');
  if(table==='evaluations')this.db.prepare('INSERT INTO evaluations VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash').run(key,extra.from,extra.scope,extra.rule,state.epoch,payload,bytes,hash(key+'\n'+payload));
  else this.db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET epoch=excluded.epoch,updated=excluded.updated,payload=excluded.payload,bytes=excluded.bytes,hash=excluded.hash').run(key,state.epoch,this.now(),payload,bytes,hash(key+'\n'+payload));
  this.db.prepare('UPDATE state SET '+table+'_count='+table+'_count+?,'+table+'_bytes='+table+'_bytes+? WHERE id=1').run(old?0:1,bytes-(old?.bytes??0));
 }
 readEvaluation(from,scope,{rule={},epoch=this.state().epoch}={}){
  const r=normalizeVolumeRule(rule),s=normalizeSecurityVolumeScope(this.instance,scope);
  if(!integer(from)||from%this.width||r.bucketMinutes!==this.bucketMinutes||!integer(epoch)||epoch<1||epoch!==this.state().epoch)fail('security-core-evaluation-context');
  const key=hash(JSON.stringify([from,scopeKey(s),JSON.stringify(r),epoch])),row=this.valueRow('evaluations',key);
  if(row&&row.epoch!==epoch)fail('security-core-corrupt-value');
  return row?this.decodeValue(row,key):null;
 }
 evaluate(from,scope,{rule={},unresolved}={}){return this.#evaluatePrepared(from,scope,{rule,unresolved},this.#prepareEvaluation(from));}
 #prepareEvaluation(from,withProfile=false){
  this.range(from);const meta=this.db.prepare('SELECT sequence,hash,bytes,octet_length(payload) actual,pending,incomplete,finalized,coverage,collector FROM hot WHERE from_ms=?').get(from),state=this.state();
  if(state.owner!==this.owner)fail('security-core-stale-writer');
  if(!meta||meta.pending||meta.incomplete||!meta.finalized){this.#evaluationCache=null;fail('security-core-not-finalized');}
  if(meta.actual!==meta.bytes||meta.bytes>L.checkpointBytes)fail('security-core-corrupt-checkpoint');
  const signature=JSON.stringify([from,meta.sequence,meta.hash,meta.bytes,state.epoch,meta.coverage,meta.collector]);
  if(this.#evaluationCache?.signature===signature&&(!withProfile||this.#evaluationCache.withProfile))return this.#evaluationCache;
  this.#evaluationCache=null;const raw=this.readHot(from),bucket=SecurityAggregationBucket.restore(raw.checkpoint),records=new Map(bucket.buckets({closed:true,coverage:raw.coverage,collector:raw.collector}).map(r=>[scopeKey(r.bucket.scope),withProfile?{bucket:r.bucket,evidence:{recordTypes:r.evidence.recordTypes,distinctDomains:r.evidence.distinctDomains}}:{bucket:r.bucket}]));
  // One immutable finalized bucket only; retain normalized counters, not sketches/checkpoint/raw payload.
  if(records.size>193||Buffer.byteLength(JSON.stringify([...records.values()]))>L.checkpointBytes)fail('security-core-prepared-budget');
  const {checkpoint,payload,...saved}=raw;this.#evaluationCache={signature,saved,epoch:state.epoch,records,withProfile};return this.#evaluationCache;
 }
 evaluateBatch(from,items,options={}){
  const track=this.behavior.keys.size>0;
  return this.#runPreparedBatch(from,items,options,(item,prepared,rule)=>
   this.#evaluatePrepared(from,item.scope,{rule,unresolved:item.unresolved},prepared),track);
 }
 // Explicit local assessment only. No baseline writes, automatic scheduling or alerts.
 profileBatch(from,items,{profiles, ...options}={}){
  if(!(profiles instanceof Map)||profiles.size>16)fail('security-core-profile-budget');
  return this.#runPreparedBatch(from,items,options,(item,prepared,rule)=>{
   const record=prepared.records.get(scopeKey(item.scope)),state=this.state();
   if(state.owner!==this.owner||state.epoch!==prepared.epoch)fail('security-core-snapshot-changed');
   const {bucket}=record;
   if(rule.bucketMinutes!==undefined&&rule.bucketMinutes!==this.bucketMinutes)fail('security-core-rule-window');
   rule=normalizeVolumeRule({...rule,bucketMinutes:this.bucketMinutes});
   const context=securityVolumeContext(bucket,rule);
   const saved=profiles.has(context)?profiles.get(context):null;
   const result=updateBehaviorProfile({...record,bucket:coveredBucket(bucket,state)},saved,
    {epoch:prepared.epoch,rule,unresolved:item.unresolved});
   return {context,...result};
  },true);
 }
 #runPreparedBatch(from,items,{rule={},cancelled=()=>false,clock=()=>performance.now()},evaluate,withProfile=false){
  if(!Array.isArray(items)||items.length<1||items.length>16||items.some(x=>!x||typeof x!=='object'||Object.keys(x).length!==2||!Object.hasOwn(x,'scope')||typeof x.unresolved!=='boolean')||new Set(items.map(x=>scopeKey(x.scope))).size!==items.length)fail('security-core-batch-budget');
  const started=clock(),check=()=>{if(cancelled())fail('security-core-cancelled');};check();const prepared=this.#prepareEvaluation(from,withProfile);
  normalizeVolumeRule(rule);if(items.some(x=>!prepared.records.has(scopeKey(x.scope))))fail('security-core-scope-missing');const results=[];
  for(const item of items){check();if(clock()-started>50)break;results.push(evaluate(item,prepared,rule));}
  return {results,processed:results.length,remaining:items.length-results.length,complete:results.length===items.length};
 }
 #evaluatePrepared(from,scope,{rule={},unresolved}={},prepared){
  if(typeof unresolved!=='boolean')fail('security-core-unresolved-required');if(rule.bucketMinutes!==undefined&&rule.bucketMinutes!==this.bucketMinutes)fail('security-core-rule-window');const {saved}=prepared;const record=prepared.records.get(scopeKey(scope));if(!record)fail('security-core-scope-missing');const r=normalizeVolumeRule({...rule,bucketMinutes:this.bucketMinutes}),ruleText=JSON.stringify(r),sk=scopeKey(record.bucket.scope),context=securityVolumeContext(record.bucket,r),bk=hash(context+'\n'+ruleText),ck=hash(sk+'\n'+ruleText);
  return this.transaction(()=>{
   const hot=this.db.prepare('SELECT hash,pending,incomplete,finalized,coverage,collector FROM hot WHERE from_ms=?').get(from);if(this.state().epoch!==prepared.epoch||hot?.hash!==saved.hash||hot.pending||hot.incomplete||!hot.finalized||hot.coverage!==saved.coverage||hot.collector!==saved.collector)fail('security-core-snapshot-changed');const state=this.state(),ek=hash(JSON.stringify([from,sk,ruleText,state.epoch]));const cached=this.valueRow('evaluations',ek);if(cached)return {duplicate:true,...this.decodeValue(cached,ek)};
   if(state.last_evaluation>from+this.width)fail('security-core-evaluation-order');
   const current=coveredBucket(record.bucket,state);
   const raw=this.valueRow('baselines',bk),base=raw?.epoch===state.epoch?validateSecurityVolumeBaseline(this.decodeValue(raw,bk),current,r):null,prior=this.valueRow('continuity',ck),previous=prior?.epoch===state.epoch?this.decodeValue(prior,ck):null;
   const assessment=assessSecurityVolume(current,base,{rule:r,previous,unresolved}),learned=learnSecurityVolume(current,base,{rule:r,unresolved});
   if(learned.trained)this.putValue('baselines',bk,learned.state);this.putValue('continuity',ck,assessment);const result={assessment,trained:learned.trained,trainingReason:learned.reason};this.putValue('evaluations',ek,result,{from,scope:sk,rule:ruleText});this.db.prepare('UPDATE state SET last_evaluation=max(last_evaluation,?) WHERE id=1').run(current.toMs);
   if(record.evidence&&learned.trained&&this.behavior.keys.size)
    return {duplicate:false,...result,behavior:this.behavior.learn({...record,bucket:current},state.epoch,r)};
   return {duplicate:false,...result};
  });
 }
 acknowledge(from,{rule={}}={}){this.range(from);if(rule.bucketMinutes!==undefined&&rule.bucketMinutes!==this.bucketMinutes)fail('security-core-rule-window');const r=normalizeVolumeRule({...rule,bucketMinutes:this.bucketMinutes}),ruleText=JSON.stringify(r);return this.transaction(()=>{const raw=this.hotRow(from);if(!raw?.finalized||raw.pending||raw.incomplete)fail('security-core-not-finalized');const count=this.decodeHot(raw).rows.size,n=this.db.prepare('SELECT count(*) n FROM evaluations WHERE from_ms=? AND rule=? AND epoch=?').get(from,ruleText,this.state().epoch).n;if(n!==count)fail('security-core-evaluation-incomplete');this.db.prepare('UPDATE hot SET consumed=1 WHERE from_ms=?').run(from);return {consumed:true};});}
 deleteHotInside(from){const stats=this.db.prepare('SELECT count(*) n,coalesce(sum(bytes),0) bytes FROM evaluations WHERE from_ms=?').get(from);this.db.prepare('DELETE FROM hot WHERE from_ms=?').run(from);this.db.prepare('UPDATE state SET evaluations_count=evaluations_count-?,evaluations_bytes=evaluations_bytes-? WHERE id=1').run(stats.n,stats.bytes);}
 discard(from){this.range(from);return this.transaction(()=>{this.lossInside(from,from+this.width);this.deleteHotInside(from);return {discarded:true};});}
 prune(){return this.transaction(()=>{let removed=this.behavior.installed?this.behavior.prune():0;const state=this.state();for(const raw of this.db.prepare('SELECT from_ms,consumed FROM hot WHERE from_ms<? ORDER BY from_ms LIMIT 2').all(Math.floor(this.now()/this.width)*this.width-this.width)){if(!raw.consumed)continue;this.deleteHotInside(raw.from_ms);removed++;}for(const table of ['baselines','continuity']){const rows=this.db.prepare('SELECT key,bytes FROM '+table+' WHERE epoch<? ORDER BY epoch,updated,key LIMIT 64').all(state.epoch);if(rows.length<64)rows.push(...this.db.prepare('SELECT key,bytes FROM '+table+' WHERE epoch=? AND updated<? ORDER BY updated,key LIMIT ?').all(state.epoch,this.now()-L.retentionMs,64-rows.length));for(const row of rows)this.db.prepare('DELETE FROM '+table+' WHERE key=?').run(row.key);this.db.prepare('UPDATE state SET '+table+'_count='+table+'_count-?,'+table+'_bytes='+table+'_bytes-? WHERE id=1').run(rows.length,rows.reduce((n,r)=>n+r.bytes,0));removed+=rows.length;}return {removed};});}
 close({clean=false}={}){if(this.closed)return;try{if(clean)this.transaction(()=>{if(this.db.prepare('SELECT count(*) n FROM hot WHERE pending=1').get().n)fail('security-core-pending-close');this.db.prepare('UPDATE state SET closed_at=? WHERE id=1').run(this.now());});}finally{this.#evaluationCache=null;this.closed=true;this.db.close();}}
}
