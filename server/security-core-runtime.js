import {SecurityCapture} from './security-core-capture.js';
import {SecurityController} from './security-core-controller.js';
import {segmentHistoryReadAllowed} from './segment-history-routes.js';
export function createSecurityRuntime(options={}){return options.enabled===true&&options.mode==='continuous'&&options.store&&options.collector?new SecurityRuntime(options):null;}
// Passive runtime owner; driven only by the existing collector tick.
export class SecurityRuntime{
 constructor({store,collector,file,storageHealth,resources={},getEnrichment=()=>false,now=Date.now,...options}){
  Object.assign(this,{store,collector,storageHealth,getEnrichment,now});this.behaviorEnabled=options.behavior===true;this.closing=false;this.statusCache=null;this.statusPending=false;
  this.capture=new SecurityCapture({...options,file,instance:collector.instance,mode:'continuous',enabled:true,maxPending:resources.maxPending??2000,now,available:()=>this.allowed(),
   storage:storageHealth?{analyticsFile:storageHealth.file,quotaBytes:storageHealth.quotaBytes,minFreeBytes:storageHealth.minFreeBytes}:null});
  this.controller=new SecurityController({capture:this.capture,collector,available:()=>this.allowed(),now});store.securityCore=this.capture;
 }
 allowed(){try{const c=this.collector;if(this.closing)return this.storageHealth?.sample().state==='healthy'&&this.store.pendingEvents===0&&!this.getEnrichment();return segmentHistoryReadAllowed({healthy:this.storageHealth?.sample().state==='healthy',pendingEvents:this.store.pendingEvents,enrichmentInFlight:this.getEnrichment(),bufferedEvents:c.bufferedEvents,bufferedBytes:c.bufferedBytes,maxBufferedEvents:c.maxBufferedEvents,maxBufferedBytes:c.maxBufferedBytes,flushError:c.lastFlushError,stopping:c.stopping});}catch{return false;}}
 canRead(){const c=this.capture,s=c.service.stats();return !this.closing&&this.allowed()&&!this.controller.running&&!this.controller.scheduled&&!c.running&&!c.scheduled&&!c.queue.length&&!c.lossRange&&!s.inFlight&&!s.queued;}
 readRecovery(options){return this.canRead()?this.capture.service.recoveryState(options):Promise.resolve({error:'security-core-recovery-deferred',outcome:'not-started'});}
 async recoverGap(from,revision,options={}){if(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision))return {error:'security-core-invalid-recovery-request',outcome:'not-started'};if(!this.canRead())return {error:'security-core-recovery-deferred',outcome:'not-started'};const value=await this.controller.recoverGap(from,{...options,revision});this.statusCache=null;
  return value.state==='recovered-gap'?{result:{version:1,recovered:true,fromMs:value.fromMs,eventId:value.eventId,coverage:'gapped',evaluated:false}}:{error:/^security-core-[a-z-]+$/.test(value.reason)?value.reason:'security-core-recovery-deferred',outcome:value.outcome??'not-started'};
 }
 async status({signal}={}){
  if(!this.allowed()||this.closing)return {state:'degraded',reason:'resource-or-m0-priority',evidence:null};
  const c=this.capture,w=c.width,at=this.now(),from=Math.floor((at-120000)/w)*w-w;
  if(c.lossRange)return {state:'gapped',reason:'capture-loss-pending',evidence:null};
  const q=from>=0?c.windowQuality(from,from+w,this.collector):null;
  if(q?.collector!=='ready')return {state:'degraded',reason:'collector-not-ready',evidence:null};
  if(q?.coverage!=='observed')return {state:q?.coverage==='gapped'?'gapped':'awaiting-source',reason:q?.reason??'awaiting-window',evidence:null};
  if(!c.service.stats().workerAlive)return {state:'awaiting-source',reason:'no-instance-assessment',evidence:null};
  if(!this.canRead()||this.statusPending)return {state:'degraded',reason:'capture-or-worker-busy',evidence:null};
  const signature=()=>{const s=c.service.stats();return JSON.stringify([s.starts,s.completed,s.timeouts,s.failures,s.uncertainWrites]);};
  if(this.statusCache&&this.statusCache.signature===signature()&&at>=this.statusCache.at&&at-this.statusCache.at<1000)return this.statusCache.value;
  this.statusPending=true;try{const response=await c.service.detectionStatus({signal});const q=c.windowQuality(from,from+w,this.collector);if(!this.canRead()||q.collector!=='ready'||q.coverage!=='observed')return {state:q.coverage==='gapped'?'gapped':'degraded',reason:'status-context-changed',evidence:null};const value=response.error?{state:'degraded',reason:'status-unavailable',evidence:null}:response.result;this.statusCache={at,value,signature:signature()};return value;}catch{return {state:'degraded',reason:'status-unavailable',evidence:null};}finally{this.statusPending=false;}
 }
 close(){this.closeTask??=(async()=>{this.closing=true;return this.capture.close();})();return this.closeTask;}
}
