export function createSecurityController(options={}){return options.enabled===true&&options.capture?new SecurityController(options):null;}
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<=8.64e15;
// Invoked by an existing owner tick. No own timer, scan, network or automatic recovery eviction.
export class SecurityController{
 constructor({capture,collector,available=()=>false,now=Date.now,intervalMs=1000}={}){if(!capture||!Number.isInteger(intervalMs)||intervalMs<1000||intervalMs>60000)throw TypeError('Invalid Security controller');Object.assign(this,{capture,collector,available,now,intervalMs});this.lastAt=null;this.lastCheckpointMinute=null;this.last=null;this.running=null;this.scheduled=false;this.stopping=false;this.expired=0;this.zeroCreated=0;this.ticks=0;this.deferrals=0;capture.controller=this;}
 requestTick(){if(this.stopping||this.scheduled||this.running)return false;const at=this.now();if(!time(at)||this.lastAt!==null&&(at<this.lastAt||at-this.lastAt<this.intervalMs))return false;this.scheduled=true;setImmediate(()=>{this.scheduled=false;if(!this.stopping)void this.runOnce();});return true;}
 async runOnce(){if(this.running)return {state:'deferred',reason:'controller-busy'};if(this.stopping)return {state:'closed'};const at=this.now();if(!time(at))return this.last={state:'degraded',reason:'clock-invalid'};if(this.lastAt!==null&&(at<this.lastAt||at-this.lastAt<this.intervalMs))return {state:'deferred',reason:at<this.lastAt?'clock-backwards':'cadence'};this.lastAt=at;this.ticks++;
  this.running=this.work(at).catch(()=>({state:'degraded',reason:'controller-error'}));try{const result=await this.running;if(result.state==='deferred')this.deferrals++;this.last=result;return result;}finally{this.running=null;try{this.onSettled?.();}catch{/* Optional lower-priority work cannot fail Core. */}}
 }
 deferred(reason){return {state:'deferred',reason};}
 free(){const c=this.capture,s=c.service.stats();return !c.running&&!c.scheduled&&!s.inFlight&&!s.queued&&!c.stopping;}
 allowed(){try{return this.available()===true;}catch{return false;}}
 async call(promise){const reply=await promise;if(reply?.error)throw Object.assign(Error('Security operation unavailable'),{code:reply.error,outcome:reply.outcome});return reply.result;}
 async work(at){const c=this.capture,w=c.width;for(const [id,timestamp]of c.pending)if(timestamp<at-120000){c.pending.delete(id);c.loss(timestamp);this.expired++;}
  if(!this.allowed())return this.deferred('resource-pressure');if(!this.free())return this.deferred('capture-busy');
  if(c.lossRange||c.queue.length){c.schedule();return this.deferred('capture-work');}
  const recent=Math.floor((at-120000)/w)*w-w,current=Math.floor(at/w)*w;
  if(!c.service.stats().workerAlive){if(recent<0||recent<current-w)return this.deferred('awaiting-close');const q=c.windowQuality(recent,recent+w,this.collector);if(q.coverage!=='observed'||q.collector!=='ready'||!q.provenance.closed)return this.deferred(q.reason);}
  let snapshot;try{snapshot=await this.call(c.service.coreState());}catch(error){return {state:'degraded',reason:error.code??'worker-unavailable',outcome:error.outcome??'failed'};}
  if(snapshot?.version!==1||snapshot.instance!==c.instance||snapshot.width!==w||!Number.isSafeInteger(snapshot.epoch)||snapshot.epoch<1||!Array.isArray(snapshot.hot)||snapshot.hot.length>2||snapshot.hot.some((r,i)=>!time(r.fromMs)||r.fromMs%w||i&&r.fromMs<=snapshot.hot[i-1].fromMs||['pending','incomplete','finalized','consumed'].some(k=>typeof r[k]!=='boolean')))return {state:'degraded',reason:'worker-state-invalid'};
  if(!this.allowed()||!this.free())return this.deferred('capture-busy');if(c.lossRange||c.queue.length)return this.deferred('capture-work');
  let target=snapshot.hot.find(row=>!row.consumed);
  if(target?.incomplete)return {state:'degraded',reason:'incomplete-bucket',fromMs:target.fromMs,recoveryRequired:true};
  if(target?.pending&&this.last?.recoveryRequired&&this.last.fromMs===target.fromMs)return {state:'degraded',reason:'unresolved-pending',fromMs:target.fromMs,recoveryRequired:true};
  if(!target){
   if(snapshot.hot.some(row=>row.consumed&&row.fromMs<current-w)){try{await this.call(c.service.prune());return {state:'maintained',reason:'pruned-consumed'};}catch(error){return {state:'degraded',reason:error.code??'prune-failed'};}}
   if(recent<0||recent<current-w)return this.deferred('zero-window-expired');if(snapshot.hot.some(row=>row.fromMs===recent))return {state:'idle',reason:'already-consumed'};
   const q=c.windowQuality(recent,recent+w,this.collector);if(q.coverage!=='observed'||q.collector!=='ready'||!q.provenance.closed)return this.deferred(q.reason);
   try{const seeded=await this.call(c.service.ensureEmpty(recent,{fromMs:recent,toMs:recent+w,coverage:q.coverage,collector:q.collector}));if(seeded.created)this.zeroCreated++;target={fromMs:recent,pending:false,incomplete:false};}catch(error){return {state:'degraded',reason:error.code??'empty-failed',outcome:error.outcome??'failed'};}
  }
  const from=target.fromMs;if(at<from+w+120000){const minute=Math.floor(at/60000);if(snapshot.hot.some(row=>row.pending)&&this.lastCheckpointMinute!==minute){try{await this.call(c.service.flush({force:false}));this.lastCheckpointMinute=minute;return {state:'maintained',reason:'checkpoint-flushed'};}catch(error){return {state:'degraded',reason:error.code??'flush-failed',outcome:error.outcome??'failed'};}}return this.deferred('awaiting-close');}
  if(target.pending){try{await this.call(c.service.flush({force:true}));}catch(error){return {state:'degraded',reason:error.code??'flush-failed',outcome:error.outcome??'failed'};}}
  if(!this.allowed()||!this.free()||c.lossRange||c.queue.length)return this.deferred('capture-work');
  const q=c.windowQuality(from,from+w,this.collector);if(q.state==='pending'||q.collector!=='ready')return this.deferred(q.reason);
  try{const result=await this.call(c.service.step({quality:{fromMs:from,toMs:from+w,coverage:q.coverage,collector:q.collector}}));return {...result,...(result.state==='degraded'&&result.reason==='incomplete-bucket'?{recoveryRequired:true}:{}),qualityReason:q.reason};}catch(error){return {state:'degraded',reason:error.code??'step-failed',outcome:error.outcome??'failed'};}
 }
 stats(){return {ticks:this.ticks,deferrals:this.deferrals,expired:this.expired,zeroCreated:this.zeroCreated,running:Boolean(this.running||this.scheduled),last:this.last};}
 async recoverGap(from,{revision,signal}={}){
  if(signal?.aborted)return this.deferred('recovery-cancelled');
  if(this.stopping||this.running||this.scheduled||!this.allowed()||!this.free())return this.deferred('recovery-unavailable');const c=this.capture,w=c.width;
  if(!time(from)||from%w||this.now()<from+w+120000)return {state:'degraded',reason:'recovery-window-invalid'};
  for(const [id,timestamp]of c.pending)if(timestamp>=from&&timestamp<from+w&&timestamp<this.now()-120000){c.pending.delete(id);c.loss(timestamp);this.expired++;}
  if(c.lossRange||c.queue.length||[...c.pending.values()].some(t=>t>=from&&t<from+w)){c.schedule();return this.deferred('capture-work');}
  this.running=(async()=>{try{const result=await this.call(c.service.recoverGap(from,{revision,signal}));c.qualityTracker.loss(from,from+w);c.failed=true;return {state:'recovered-gap',...result};}catch(error){return {state:'degraded',reason:error.code??'recovery-failed',outcome:error.outcome??'failed'};}})();
  try{const result=await this.running;this.last=result;return result;}finally{this.running=null;}
 }
 async close(){this.stopping=true;await this.running;}
}
