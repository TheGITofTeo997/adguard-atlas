import {normalizeFirstSeenObservation,validateFirstSeenReceipt} from './security-first-seen-data.js';
import {normalizeClientInstance} from './client-identity.js';
import {FIRST_SEEN_COPY_LIMITS as C,normalizeFirstSeenCopies,summarizeFirstSeenCopies} from './security-first-seen-copies.js';

export const FIRST_SEEN_BUFFER_LIMITS=Object.freeze({groups:256,bytes:1048576,input:128,batchGroups:64,batches:4,flushMs:60000,admissionMs:120000});
const L=FIRST_SEEN_BUFFER_LIMITS,time=n=>Number.isSafeInteger(n)&&n>=0&&n<8.64e15;
export function createSecurityFirstSeenBuffer(options={}){return options.enabled===true&&options.mode==='continuous'?new SecurityFirstSeenBuffer(options):null;}

// RAM only until an explicit tick/flush/reconcile. No timer, raw reader or DNS access.
// Coalescing preserves first AND last, not query counts or evidence of complete traffic.
export class SecurityFirstSeenBuffer{
 #queue=new Map();#active=[];#bytes=0;#handshake=null;#running=null;#closing=null;#stopping=false;#blocked=false;#gap=null;#lastClock;#lastTick=null;
 #counts={offered:0,coalesced:0,committedGroups:0,committedPoints:0,unknownPoints:0,acknowledgedCopies:0,unknownCopies:0,dropped:0,uncertain:0};#error=null;#recoveryRevision=0;#mutations=0;
 constructor({instance,service,now=Date.now,available=()=>false,observer=null}){
  normalizeClientInstance(instance);if(!service||!['status','observe','noteGap','close'].every(k=>typeof service[k]==='function')||!time(now()))throw TypeError('Invalid First Seen buffer');
  this.observer=observer;this.instance=instance;this.service=service;this.now=now;this.available=available;this.#lastClock=now();
 }
 #notify(name,value){if(!this.observer?.[name])return true;try{this.observer[name](structuredClone(value));return true;}catch{this.#blocked=true;this.#error='security-first-seen-observer-error';return false;}}
 #clock(){const at=this.now();if(!time(at)||at<this.#lastClock){this.#loss(this.#lastClock,this.#lastClock,0);this.#blocked=true;this.#error='security-first-seen-clock-regression';return null;}this.#lastClock=at;return at;}
 #allowed(signal){if(signal?.aborted)return false;try{return this.available()===true;}catch{return false;}}
 #loss(first,last,count,uncertain=false){this.#recoveryRevision++;first=Math.min(first,this.#lastClock);this.#gap={from:Math.min(first,this.#gap?.from??first),to:Math.max(last+1,this.#gap?.to??0)};this.#counts[uncertain?'uncertain':'dropped']+=count;this.#notify('loss',{from:first,to:last+1});}
 #compatible(old,item){if(!old)return true;return new Set([...old.copies.keys(),...item.copies.keys()]).size<=C.windows&&[...old.copies.values(),...item.copies.values()].reduce((n,count)=>n+count,0)<=C.perGroup;}
 #merge(target,item){const old=target.get(item.key);if(old){old.first=Math.min(old.first,item.first);old.last=Math.max(old.last,item.last);for(const [from,count]of item.copies)old.copies.set(from,(old.copies.get(from)??0)+count);return false;}target.set(item.key,item);return true;}
 markLoss(from,to=from){const at=this.#clock();if(at===null)return false;if(!time(from)||!time(to)||from>to||to>at+2000)throw TypeError('Invalid First Seen loss');this.#loss(from,to,0);return true;}
 requireReconciliation(reason='security-first-seen-runtime-uncertain'){if(!/^security-first-seen-[a-z-]+$/.test(reason))throw TypeError('Invalid First Seen reason');this.#blocked=true;this.#error=reason;const at=this.#clock();if(at!==null)this.#loss(at,at,0);}
 offer(observations,{mode='live'}={}){
  if(this.#stopping)return {accepted:false,reason:'stopping'};
  const at=this.#clock();if(at===null)return {accepted:false,reason:'clock-regression'};
  if(mode!=='live')return {accepted:false,reason:'not-live'};
  if(!Array.isArray(observations)||!observations.length||observations.length>L.input){this.#loss(at,at,1);return {accepted:false,reason:'input-budget'};}
  // Stage the entire bounded admission. Invalid suffixes never leave a valid prefix.
  const staged=new Map();let coalesced=0;
  try{for(const input of observations){const row=normalizeFirstSeenObservation(input,this.instance);if(row.atMs<at-L.admissionMs||row.atMs>at+2000)throw Error();
   const key=JSON.stringify([row.key,row.value,row.origin]),observation={namespace:row.config,value:row.value,origin:row.origin},size=2*(Buffer.byteLength(JSON.stringify(observation))+Buffer.byteLength(key))+640;
   if(!this.#merge(staged,{key,observation,first:row.atMs,last:row.atMs,size,copies:new Map([[Math.floor(row.atMs/C.widthMs)*C.widthMs,1]])}))coalesced++;
  }}catch{this.#loss(at,at,observations.length);return {accepted:false,reason:'invalid-observation'};}
  for(const item of staged.values()){const old=this.#queue.get(item.key);if(old&&old.first<at-L.admissionMs){this.#queue.delete(item.key);this.#bytes-=old.size;this.#loss(old.first,old.last,1);}}
  if([...staged.values()].some(item=>!this.#compatible(this.#queue.get(item.key),item))){for(const item of staged.values())this.#loss(item.first,item.last,1);return {accepted:false,reason:'copy-budget'};}
  const additions=[...staged.values()].filter(item=>!this.#queue.has(item.key));
  if(this.#queue.size+this.#active.length+additions.length>L.groups||this.#bytes+additions.reduce((n,item)=>n+item.size,0)>L.bytes){for(const item of staged.values())this.#loss(item.first,item.last,1);return {accepted:false,reason:'buffer-budget'};}
  for(const item of staged.values()){if(this.#merge(this.#queue,item))this.#bytes+=item.size;else coalesced++;}
  this.#counts.offered+=observations.length;this.#counts.coalesced+=coalesced;return {accepted:true,groups:staged.size};
 }
 async #call(method,...args){try{return await this.service[method](...args);}catch{return {error:'security-first-seen-adapter-error',outcome:method==='status'?'failed':'unknown'};}}
 #status(value){const s=value?.result,c=s?.context;if(value?.error||s?.version!==1||s.schemaVersion!==7||s.instance!==this.instance||!Number.isSafeInteger(s.lastSequence)||s.lastSequence<0||!Number.isSafeInteger(s.nextSequence)||s.nextSequence!==s.lastSequence+1||!Number.isSafeInteger(c?.generation)||c.generation<1||c.absence!=='unknown'||c.completeTraffic!==false)throw Error('status');return {sequence:s.nextSequence,generation:c.generation};}
 anchor(reply){if(this.#running||this.#blocked||this.#gap)return false;try{const next=this.#status(reply);if(this.#handshake&&(next.generation!==this.#handshake.generation||next.sequence!==this.#handshake.sequence))throw Error();this.#handshake=next;return this.#notify('state',{generation:next.generation,lastSequence:next.sequence-1});}catch{this.requireReconciliation('security-first-seen-seal-state-conflict');return false;}}
 async #sync(options){const r=await this.#call('status',options);if(r.error){this.#error=r.error;return false;}try{this.#handshake=this.#status(r);return this.#notify('state',{generation:this.#handshake.generation,lastSequence:this.#handshake.sequence-1});}catch{this.#blocked=true;this.#error='security-first-seen-status-protocol';const at=this.#clock();if(at!==null)this.#loss(at,at,0);return false;}}
 async #writeGap(options){if(!this.#gap)return true;if(!this.#allowed(options.signal))return false;
  const gap={...this.#gap},r=await this.#call('noteGap',gap.from,gap.to,options),c=r.result;
  if(r.error){this.#error=r.error;this.#handshake=null;if(r.outcome!=='not-started')this.#blocked=true;return false;}
  if(!Number.isSafeInteger(c?.generation)||c.generation!==this.#handshake.generation+1||c.absence!=='unknown'||c.completeTraffic!==false||c.gap?.fromMs>gap.from||c.gap?.toMs<gap.to||!time(c.gap?.fromMs)||!time(c.gap?.toMs)){this.#blocked=true;this.#handshake=null;this.#error='security-first-seen-gap-protocol';return false;}
  if(options.auditToken&&(c.recovery?.token!==options.auditToken||c.recovery.status!=='applied'||c.recovery.generation!==c.generation||!Number.isSafeInteger(c.recovery.id)||c.recovery.id<1||options.auditId!==undefined&&c.recovery.id!==options.auditId)){this.#blocked=true;this.#handshake=null;this.#error='security-first-seen-gap-protocol';return false;}this.#handshake.generation=c.generation;this.#mutations++;if(!this.#notify('state',{generation:c.generation,lastSequence:this.#handshake.sequence-1}))return false;
  // Admissions may have added losses while awaiting this write: preserve that union.
  if(this.#gap.from===gap.from&&this.#gap.to===gap.to)this.#gap=null;return this.#gap===null;
 }
 #restore(){const at=this.#clock();for(const item of this.#active){if(at===null||item.first<at-L.admissionMs||!this.#compatible(this.#queue.get(item.key),item)){this.#bytes-=item.size;this.#loss(item.first,item.last,1);continue;}if(!this.#merge(this.#queue,item))this.#bytes-=item.size;}this.#active=[];}
 #discardActive(uncertain){for(const item of this.#active){this.#bytes-=item.size;this.#loss(item.first,item.last,1,uncertain);}this.#active=[];}
 async #flush(options){
  if(this.#blocked)return {state:'reconciliation-required'};
  if(!this.#queue.size&&!this.#gap)return {state:'idle'};
  if(!this.#allowed(options.signal))return {state:'deferred'};
  if(!this.#handshake&&!await this.#sync(options))return {state:this.#blocked?'reconciliation-required':'deferred'};
  for(let batch=0;batch<L.batches;batch++){
   const at=this.#clock();if(at===null)return {state:'reconciliation-required'};
   for(const [key,item]of this.#queue)if(item.first<at-L.admissionMs||item.last>at+2000){this.#queue.delete(key);this.#bytes-=item.size;this.#loss(item.first,item.last,1);}
   if(!await this.#writeGap(options))return {state:this.#blocked?'reconciliation-required':'deferred'};
   if(!this.#queue.size)return {state:'flushed'};
   if(!this.#allowed(options.signal))return {state:'deferred'};
   this.#active=[...this.#queue.values()].slice(0,L.batchGroups);for(const item of this.#active)this.#queue.delete(item.key);
   const observations=[],groups=[];for(const item of this.#active){const indexes=[];for(const atMs of item.first===item.last?[item.first]:[item.first,item.last]){indexes.push(observations.length);observations.push({...item.observation,atMs});}groups.push({indexes,windows:[...item.copies].sort((a,b)=>a[0]-b[0]).map(([fromMs,count])=>({fromMs,count}))});}const sequence=this.#handshake.sequence,copies={version:1,groups};
   const reply=await this.#call('observe',{sequence,mode:'live',observations,copies},options);
   if(reply.error){this.#error=reply.error;if(reply.outcome==='not-started'){this.#restore();this.#handshake=null;return {state:'deferred'};}
    this.#discardActive(true);this.#blocked=true;this.#handshake=null;return {state:'reconciliation-required'};}
   try{const r=validateFirstSeenReceipt(reply.result,sequence);if(r.generation!==this.#handshake.generation||r.results.length!==observations.length||r.duplicate!==false||r.historical!==false||r.receiptState!=='available')throw Error();const rows=observations.map(row=>normalizeFirstSeenObservation(row,this.instance)),expected=summarizeFirstSeenCopies(normalizeFirstSeenCopies(copies,rows),rows,r.results);if(JSON.stringify(r.copies)!==JSON.stringify(expected))throw Error();
    if(!this.#notify('committed',{generation:r.generation,sequence,copies:r.copies}))throw Error();
    this.#counts.committedGroups+=this.#active.length;this.#counts.committedPoints+=observations.length;this.#counts.unknownPoints+=r.unknown;this.#counts.acknowledgedCopies+=r.copies.represented;this.#counts.unknownCopies+=r.copies.unknown;
   }catch{this.#error='security-first-seen-observe-protocol';this.#discardActive(true);this.#blocked=true;this.#handshake=null;return {state:'reconciliation-required'};}
   for(const item of this.#active)this.#bytes-=item.size;this.#active=[];this.#handshake.sequence++;this.#mutations++;
  }return {state:this.#queue.size?'bounded-yield':'flushed'};
 }
 #exclusive(task){if(this.#running)return Promise.resolve({state:'busy'});this.#running=task();return this.#running.finally(()=>{this.#running=null;});}
 flush(options={}){if(this.#stopping)return Promise.resolve({state:'stopping'});return this.#exclusive(()=>this.#flush(options));}
 tick(options={}){const at=this.#clock();if(at===null)return Promise.resolve({state:'reconciliation-required'});if(this.#lastTick!==null&&at-this.#lastTick<L.flushMs)return Promise.resolve({state:'not-due'});
  const oldest=Math.min(...[...this.#queue.values()].map(item=>item.first));if(!this.#gap&&at-oldest<L.flushMs)return Promise.resolve({state:'not-due'});const previous=this.#lastTick,mutations=this.#mutations;this.#lastTick=at;return this.flush(options).then(result=>{if(['deferred','busy'].includes(result.state)&&this.#mutations===mutations&&this.#lastTick===at)this.#lastTick=previous;return result;});}
 reconcile(options={}){if(this.#stopping)return Promise.resolve({state:'stopping'});return this.#exclusive(async()=>{if(this.#clock()===null)return {state:'reconciliation-required'};if(!this.#allowed(options.signal))return {state:'deferred'};
  // Explicit read + gap only. Never resubmit the uncertain batch.
  if(!await this.#sync(options))return {state:'reconciliation-required'};const expected=options.expectedState;if(expected&&(expected.generation!==this.#handshake.generation||expected.lastSequence!==this.#handshake.sequence-1)){this.#blocked=true;this.#error='security-first-seen-recovery-conflict';return {state:'reconciliation-required'};}if(options.restartInfoRange){
   const {fromMs,toMs}=options.restartInfoRange;
   if(!options.auditToken||!expected||this.#blocked||this.#gap||this.#queue.size||this.#active.length||
      !time(fromMs)||toMs!==fromMs+1||fromMs>this.now()||this.now()-fromMs>60000){
    this.#error='security-first-seen-recovery-conflict';
    return {state:'reconciliation-required'};
   }
   this.#loss(fromMs,fromMs,0);
  }
  if(!await this.#writeGap(options))return {state:'reconciliation-required'};this.#blocked=false;this.#error=null;this.#lastTick=null;return {state:'reconciled'};});}
 stats(){return {...this.#counts,pendingCopies:[...this.#queue.values(),...this.#active].reduce((n,item)=>n+[...item.copies.values()].reduce((sum,c)=>sum+c,0),0),queuedGroups:this.#queue.size,inFlightGroups:this.#active.length,bufferBytes:this.#bytes,running:Boolean(this.#running),stopping:this.#stopping,reconciliationRequired:this.#blocked,recoveryRevision:this.#recoveryRevision,lossRange:this.#gap?{fromMs:this.#gap.from,toMs:this.#gap.to}:null,gapPending:Boolean(this.#gap),lastError:this.#error,completeTraffic:false,eligibleForAlert:false};}
 close(options={}){this.#closing??=(async()=>{this.#stopping=true;await this.#running;if(!this.#blocked)await this.#flush(options);const incomplete=Boolean(this.#queue.size||this.#gap||this.#blocked);for(const item of this.#queue.values()){this.#bytes-=item.size;this.#loss(item.first,item.last,1);}this.#queue.clear();const result=await this.#call('close',{clean:!incomplete});return {...result,captureIncomplete:incomplete};})();return this.#closing;}
}
