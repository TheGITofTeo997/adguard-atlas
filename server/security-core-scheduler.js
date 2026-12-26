import {SECURITY_CORE_LIMITS} from './security-core-store.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
// Worker-side controller, still isolated. Providers must be authoritative local sources.
// No defaults that certify coverage, resolve incidents, or claim durable alert delivery.
export class SecurityCoreScheduler{
 constructor(store,{accumulator=null,qualityForBucket,unresolvedForScope,onEvaluation,now=Date.now,clock=()=>performance.now()}={}){Object.assign(this,{store,accumulator,qualityForBucket,unresolvedForScope,onEvaluation,now,clock});this.cursor=null;}
 step({rule={},cancelled=()=>false}={}){
  if([this.qualityForBucket,this.unresolvedForScope,this.onEvaluation].some(f=>typeof f!=='function'))return {state:'awaiting-context',processed:0};
  const started=this.clock(),check=()=>{if(cancelled())fail('security-core-cancelled');};check();
  let candidate=this.store.db.prepare('SELECT from_ms,pending,incomplete,finalized,hash,coverage,collector FROM hot WHERE consumed=0 ORDER BY from_ms LIMIT 1').get();
  if(!candidate)return {state:'idle',processed:0};const from=candidate.from_ms;
  if(this.now()<from+this.store.width+SECURITY_CORE_LIMITS.latenessMs)return {state:'waiting-close',fromMs:from,processed:0};
  if(candidate.incomplete)return {state:'degraded',reason:'incomplete-bucket',fromMs:from,processed:0};
  const quality=this.qualityForBucket(from,from+this.store.width);check();
  if(!quality||!['observed','gapped','unknown'].includes(quality.coverage)||!['ready','degraded','offline'].includes(quality.collector))return {state:'awaiting-quality',fromMs:from,processed:0};
  if(candidate.pending){if(!this.accumulator)return {state:'awaiting-flush',fromMs:from,processed:0};this.accumulator.flush({force:true});candidate=this.store.db.prepare('SELECT from_ms,pending,incomplete,finalized,hash,coverage,collector FROM hot WHERE from_ms=?').get(from);}
  if(!candidate||candidate.pending||candidate.incomplete)return {state:'degraded',reason:'incomplete-bucket',fromMs:from,processed:0};
  if(!candidate.finalized)this.store.finalize(from,quality);
  else if(candidate.coverage!==quality.coverage||candidate.collector!==quality.collector)fail('security-core-quality-conflict');
  const state=this.store.state(),epoch=state.epoch;if(state.owner!==this.store.owner)fail('security-core-stale-writer');
  const signature=JSON.stringify([from,candidate.hash,epoch,rule]);
  if(this.cursor?.signature!==signature){const snapshot=this.store.readHot(from);this.cursor={signature,index:0,scopes:snapshot.checkpoint.rows.map(row=>row.scope),pending:[]};}
  // Only scopes and <=16 already committed results survive a cooperative yield, never a SQLite reader.
  const {scopes}=this.cursor;let processed=0;
  if(!this.cursor.pending.length){
   const items=[];for(const scope of scopes.slice(this.cursor.index,this.cursor.index+16)){check();if(this.clock()-started>50)return {state:'delayed',reason:'time-budget',fromMs:from,processed};const unresolved=this.unresolvedForScope(scope,from,rule);if(typeof unresolved!=='boolean')return {state:'awaiting-lifecycle',fromMs:from,processed:0};items.push({scope,unresolved});}
   if(items.length)this.cursor.pending=this.store.evaluateBatch(from,items,{rule,cancelled,clock:this.clock}).results;
  }
  while(this.cursor.pending.length){check();if(this.store.state().epoch!==epoch)fail('security-core-snapshot-changed');if(this.clock()-started>50)return {state:'delayed',reason:'time-budget',fromMs:from,processed};
   const delivered=this.onEvaluation({fromMs:from,scope:scopes[this.cursor.index],epoch,result:this.cursor.pending[0]});
   if(delivered!==true)return {state:'delayed',reason:'delivery-not-durable',fromMs:from,processed};
   check();if(this.store.state().epoch!==epoch)fail('security-core-snapshot-changed');this.cursor.pending.shift();this.cursor.index++;processed++;
  }
  if(this.cursor.index===scopes.length){check();this.store.acknowledge(from,{rule});this.cursor=null;return {state:'consumed',fromMs:from,processed};}
  return {state:processed?'pending':'delayed',...(processed?{}:{reason:'time-budget'}),fromMs:from,processed,remaining:scopes.length-this.cursor.index};
 }
}
