import {validateFirstSeenRecoveryRecord} from './security-first-seen-audit.js';
import {SecurityFirstSeenSealer} from './security-first-seen-sealer.js';
import {normalizeFirstSeenNamespace,firstSeenHash} from './security-first-seen-data.js';
import {randomUUID,createHash} from 'node:crypto';
import {SecurityFirstSeenCapture} from './security-first-seen-capture.js';
import {segmentHistoryReadAllowed} from './segment-history-routes.js';
import {BUNDLED_PUBLIC_SUFFIX_SHA256} from './security-public-suffix.js';

export function firstSeenEnvironment(env={}){
 if(env.ATLAS_SECURITY_FIRST_SEEN_ENABLED!=='true')return {enabled:false};
 const list=(name,fallback,allowed)=>{const value=env[name];const result=value===undefined?fallback:typeof value==='string'&&value.length<=128?value.split(',').map(s=>s.trim()):[];if(!result.length||result.length>3||new Set(result).size!==result.length||result.some(s=>!allowed.includes(s)))throw TypeError('Invalid First Seen configuration');return result;};
 const kinds=list('ATLAS_SECURITY_FIRST_SEEN_KINDS',['registrable-domain','country'],['fqdn','registrable-domain','country']),scopes=list('ATLAS_SECURITY_FIRST_SEEN_SCOPES',['instance'],['instance','client','segment']);
 const policy=env.ATLAS_SECURITY_FIRST_SEEN_PRIVATE_SUFFIXES??'true';if(!['true','false'].includes(policy))throw TypeError('Invalid First Seen configuration');
 return {enabled:true,...(env.ATLAS_SECURITY_FIRST_SEEN_INFO==='true'?{infoEnabled:true}:{}),kinds,scopes,includePrivate:policy==='true',pslSha256:kinds.includes('registrable-domain')?BUNDLED_PUBLIC_SUFFIX_SHA256:null};
}
export function createSecurityFirstSeenRuntime(options={}){return options.enabled===true&&options.mode==='continuous'&&options.store&&options.collector?new SecurityFirstSeenRuntime(options):null;}
const code=value=>/^security-first-seen-[a-z-]+$/.test(value??'')?value:'security-first-seen-unavailable';
// Existing collector tick only. No independent polling, raw reader, DNS or alerts.
export class SecurityFirstSeenRuntime{
 #receiptAfter=null;#receiptAt=0;
 #infoAfter=null;#nextInfoAt=0;#infoPending=false;
 #owner=randomUUID();#preview=null;#running=null;#scheduled=false;#closing=false;#closed=false;#lastAt=null;#lastMaintenance=null;#last=null;#closeTask=null;
 constructor({store,collector,file,storageHealth,resources={},core=null,getEnrichment=()=>false,now=Date.now,...options}){
  if(store.securityFirstSeen)throw TypeError('First Seen owner already exists');Object.assign(this,{store,collector,storageHealth,core,getEnrichment,now});
  this.infoEnabled=options.infoEnabled===true&&Boolean(core?.capture?.service);
  const kinds=options.kinds??['registrable-domain','country'];
  this.capture=new SecurityFirstSeenCapture({...options,infoEnabled:this.infoEnabled,kinds,pslSha256:options.pslSha256??(kinds.includes('registrable-domain')?BUNDLED_PUBLIC_SUFFIX_SHA256:null),file,instance:collector.instance,now,maxPending:resources.maxPending??2000,available:()=>this.allowed(),storage:storageHealth?{analyticsFile:storageHealth.file,quotaBytes:storageHealth.quotaBytes,minFreeBytes:storageHealth.minFreeBytes}:null});store.securityFirstSeen=this.capture;this.sealer=new SecurityFirstSeenSealer({capture:this.capture,collector,now,available:()=>!this.#closing&&this.allowed(),onActivity:()=>this.storageHealth?.invalidate?.()});
 }
 #coreIdle(){const c=this.core?.capture;if(!c)return true;const s=c.service.stats();if(this.core.controller?.running||this.core.controller?.scheduled||c.running||c.scheduled||s.inFlight||s.queued)return false;if(this.#closing&&c.stopping&&!s.workerAlive)return true;return !c.stopping&&!c.queue.length&&!c.lossRange;}
 allowed(){try{if(this.#closed||!this.#coreIdle())return false;const c=this.collector,healthy=this.storageHealth?.sample().state==='healthy';if(this.#closing)return healthy&&this.store.pendingEvents===0&&!this.getEnrichment()&&c.bufferedEvents===0&&c.bufferedBytes===0&&!c.lastFlushError;
  return segmentHistoryReadAllowed({healthy,pendingEvents:this.store.pendingEvents,enrichmentInFlight:this.getEnrichment(),bufferedEvents:c.bufferedEvents,bufferedBytes:c.bufferedBytes,maxBufferedEvents:c.maxBufferedEvents,maxBufferedBytes:c.maxBufferedBytes,flushError:c.lastFlushError,stopping:c.stopping});}catch{return false;}}
 #idle(){const c=this.capture,w=c.service.stats();return !this.#running&&!this.#scheduled&&!c.stats().scheduled&&!c.stats().queued&&!c.buffer.stats().running&&!w.inFlight&&!w.queued;}
 status(){const c=this.capture.stats(),w=this.capture.service.stats(),available=this.allowed();return {version:1,enabled:true,infoEnabled:this.infoEnabled,state:this.#closed?'closed':this.#closing?'closing':c.buffer.reconciliationRequired?'reconciliation-required':!available?'deferred':w.workerAlive?'recording':'awaiting-source',coverage:'unknown',completeTraffic:false,eligibleForAlert:false,alerts:false,kinds:[...this.capture.kinds],scopes:[...this.capture.scopes],capture:{admitted:c.admitted,bufferedQueries:c.bufferedQueries,pending:c.pending,queued:c.queued,queuedBytes:c.queuedBytes,seen:c.seen,seenBytes:c.seenBytes,dropped:c.dropped,partialQueries:c.partialQueries,unknownCountryQueries:c.unknownCountryQueries,excludedCountryQueries:c.excludedCountryQueries,noDestinationQueries:c.noDestinationQueries,sourceLossRange:c.sourceLossRange},buffer:{queuedGroups:c.buffer.queuedGroups,bufferBytes:c.buffer.bufferBytes,committedGroups:c.buffer.committedGroups,committedPoints:c.buffer.committedPoints,unknownPoints:c.buffer.unknownPoints,pendingCopies:c.buffer.pendingCopies,acknowledgedCopies:c.buffer.acknowledgedCopies,unknownCopies:c.buffer.unknownCopies,uncertain:c.buffer.uncertain,gapPending:c.buffer.gapPending,reconciliationRequired:c.buffer.reconciliationRequired},worker:{state:w.state,inFlight:w.inFlight,queued:w.queued},last:this.#last,sealing:this.sealer.stats()};}
 #signature(){const b=this.capture.buffer.stats(),w=this.capture.service.stats();return JSON.stringify([b.reconciliationRequired,b.recoveryRevision,b.lastError,w.starts,w.completed,w.timeouts,w.failures]);}
 #localSignature(){const b=this.capture.buffer.stats();return JSON.stringify([b.reconciliationRequired,b.recoveryRevision,b.lastError]);}
 #activity(){const s=this.capture.service.stats();return JSON.stringify([s.starts,s.completed,s.timeouts,s.failures]);}
 #refresh(previous){const current=this.#activity();if(current!==previous)this.storageHealth?.invalidate?.();return current;}
 #exclusive(task){if(this.#running)return Promise.resolve({error:'security-first-seen-deferred',outcome:'not-started'});this.#running=task();return this.#running.finally(()=>{this.#running=null;});}
 requestTick(){if(this.#closing||this.#running||this.#scheduled)return false;const at=this.now();if(this.#lastAt!==null&&(at<this.#lastAt||at-this.#lastAt<1000))return false;this.#scheduled=true;setImmediate(()=>{this.#scheduled=false;if(!this.#closing)void this.runOnce().then(result=>{
   if(!this.infoEnabled||!this.core.canRead()||this.#closing||this.#infoPending||!this.capture.service.stats().workerAlive||
      ['sealed','deferred','reconciliation-required','closed'].includes(result.state)||this.now()<this.#nextInfoAt)return;
   this.#nextInfoAt=this.now()+5000;
   this.#infoPending=true;
   return this.prepareNextInfo({after:this.#infoAfter}).then(page=>{
    if(Object.hasOwn(page,'after'))this.#infoAfter=page.after;
   }).finally(()=>{this.#infoPending=false;});
  }).catch(()=>{this.#infoPending=false;});});return true;}
 async #bounded(task,signal){const controller=new AbortController(),abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();const timer=setTimeout(abort,2000);try{return await task({signal:controller.signal});}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}}
 runOnce(){if(this.#closing)return Promise.resolve({state:'closed'});if(this.#running||this.#scheduled)return Promise.resolve({state:'deferred'});const at=this.now();if(!Number.isSafeInteger(at)||at<0||this.#lastAt!==null&&(at<this.#lastAt||at-this.#lastAt<1000))return Promise.resolve({state:'not-due'});this.#lastAt=at;
  return this.#exclusive(()=>this.#bounded(async options=>{let result,activity=this.#activity();try{result=await this.capture.tick(options);activity=this.#refresh(activity);const w=this.capture.service.stats();if(!this.capture.buffer.stats().reconciliationRequired&&this.allowed()&&w.workerAlive&&!w.inFlight&&!w.queued&&(this.#lastMaintenance===null||at-this.#lastMaintenance>=60000)){this.#lastMaintenance=at;const maintenance=await this.capture.service.prune(options);if(maintenance.error){if(maintenance.outcome!=='not-started')this.capture.buffer.requireReconciliation(code(maintenance.error));result={state:maintenance.outcome==='not-started'?'deferred':'reconciliation-required'};}}if(!this.capture.buffer.stats().reconciliationRequired){const sealing=await this.sealer.run(options);if(sealing.state==='sealed'||sealing.state==='reconciliation-required')result=sealing;}}catch{this.capture.buffer.requireReconciliation();result={state:'reconciliation-required'};}finally{this.#refresh(activity);}this.#last={state:result.state,atMs:at};return result;}));
 }
 // Private owner operation. Capture and sealing always have priority.
 prepareNextInfo({after=null,signal}={}){
  if(this.#closing||!this.allowed()||!this.#idle()||this.#scheduled)
   return Promise.resolve({state:'deferred'});
  return this.#exclusive(()=>this.#bounded(async options=>{
   const capture=this.capture,service=capture.service;
   const sourceRevision=this.#localSignature(),worker=service.stats().starts;
   const healthy=()=>{
    const c=capture.stats(),b=c.buffer,w=service.stats();
    return !this.#closing&&!options.signal.aborted&&this.allowed()&&
     this.store.securityFirstSeen===capture&&!c.stopping&&!c.pending&&!c.scheduled&&!c.queued&&
     !b.running&&!b.gapPending&&!b.reconciliationRequired&&!b.queuedGroups&&
     this.#localSignature()===sourceRevision&&w.workerAlive&&w.starts===worker&&!w.inFlight&&!w.queued;
   };
   const deferred={state:'deferred'};
   const block=reason=>{
    capture.buffer.requireReconciliation(reason);
    return {state:'reconciliation-required'};
   };
   if(!healthy())return deferred;
   const status=await service.status(options);
   if(status.error||!healthy())return deferred;
   if(!capture.buffer.anchor(status))return block('security-first-seen-info-conflict');
   const s=status.result;
   const expectedState={generation:s.context.generation,lastSequence:s.lastSequence};
   const write=async(method,request)=>{
    try{return await service[method](request,options);}
    catch{return {error:'security-first-seen-info-unknown',outcome:'unknown'};}
    finally{this.storageHealth?.invalidate?.();}
   };
   if(!healthy())return deferred;
   // Recovery is receiver-read-only. A missing receipt is never an instruction
   // to resend a historical observation. Rotate on misses to avoid starvation.
   if(this.infoEnabled&&s.decisions?.rows>0&&this.now()>=this.#receiptAt){
    this.#receiptAt=this.now()+15000;
    const pending=await service.unconfirmedInfo({after:this.#receiptAfter},options);
    if(pending.error||!healthy())return deferred;
    const scan=pending.result;
    const digest=k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k);
    if(scan?.generation!==expectedState.generation||scan.lastSequence!==expectedState.lastSequence||
       !Number.isInteger(scan.checked)||scan.checked<0||scan.checked>4||
       scan.after!==null&&(!digest(scan.after?.id)||!Number.isSafeInteger(scan.after.updated)||scan.after.updated<0))
     return block('security-first-seen-info-recovery-protocol');
    this.#receiptAfter=scan.after;
    const identity=scan.identity;
    if(identity!==null){
     if(!digest(identity?.eventId)||!digest(identity.fingerprint)||!this.core.canRead()||
        this.store.securityCore!==this.core.capture)return deferred;
     const provider=this.core.capture.service;
     const lookup=await provider.recoverFirstSeenInfo(identity,options);
     if(lookup.error||!healthy()||!this.core.canRead()||this.store.securityCore!==this.core.capture)return deferred;
     const outcome=lookup.result;
     if(outcome===null){
      const ended=await write('reconcileInfoReceipt',{identity,expectedState,outcome:null});
      if(ended.error)return ended.outcome==='not-started'?deferred:block('security-first-seen-info-recovery-unknown');
      if(!healthy()||ended.result?.id!==identity.eventId||
         !(ended.result.status==='unconfirmed'&&ended.result.revision===1||
           ended.result.status==='invalidated'&&ended.result.revision===2))
       return block('security-first-seen-info-recovery-protocol');
      return {state:ended.result.status,after,eligibleForAlert:false};
     }
     if(outcome.eventId!==identity.eventId||outcome.outcome!=='opened'||
        !Number.isSafeInteger(outcome.epoch)||outcome.epoch<1||
        outcome.receiptId!==firstSeenHash(JSON.stringify(['first-seen-receipt',identity.eventId,identity.fingerprint,outcome.epoch])))
      return block('security-first-seen-info-recovery-protocol');
     const saved=await write('reconcileInfoReceipt',{identity,expectedState,outcome});
     if(saved.error)return saved.outcome==='not-started'?deferred:block('security-first-seen-info-recovery-unknown');
     if(!healthy()||saved.result?.id!==identity.eventId||saved.result?.status!=='delivered'||saved.result.revision!==2)
      return block('security-first-seen-info-recovery-protocol');
     return {state:'recovered',after,id:identity.eventId,eligibleForAlert:false};
    }
   }
   if(s.novelty?.rows===0)return {state:'idle',after:null};
   const page=await write('selectNovelty',{after,expectedState});
   if(page.error)return page.outcome==='not-started'?deferred:block('security-first-seen-info-selection-unknown');
   if(!healthy())return deferred;
   const result=page.result,validKey=k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k);
   if(result?.version!==1||result.generation!==expectedState.generation||result.lastSequence!==expectedState.lastSequence||
      result.eligibleForAlert!==false||!Number.isInteger(result.checked)||result.checked<0||result.checked>4||
      result.after!==null&&(!validKey(result.after)||result.after<=(after??'')))
    return block('security-first-seen-info-selection-protocol');
   const candidate=result.candidate;
   if(candidate===null)return {state:'scanned',after:result.after,checked:result.checked};
   if(!validKey(candidate?.key)||candidate.key<=(after??'')||!validKey(candidate.revision)||
      candidate.id!==firstSeenHash(JSON.stringify(['first-seen-info',1,candidate.key]))||
      !Number.isSafeInteger(candidate.fromMs)||candidate.fromMs<0||candidate.fromMs%300000)
    return block('security-first-seen-info-selection-protocol');
   const {config}=normalizeFirstSeenNamespace(candidate.namespace);
   const from=candidate.fromMs;
   const sourceReady=()=>healthy()&&capture.windowQuality(config,from,from+300000,this.collector).readyForSeal===true;
   if(!sourceReady())return deferred;
   const revision=capture.quality.revision(config,from);
   const receipt=await write('prepareNovelty',{expectedState,key:candidate.key,revision:candidate.revision});
   if(receipt.error)return receipt.outcome==='not-started'?deferred:block('security-first-seen-info-prepare-unknown');
   if(!sourceReady()||capture.quality.revision(config,from)!==revision)
    return block('security-first-seen-info-source-changed');
   const decision=receipt.result;
   if(decision?.status==='saturated'&&decision.eligibleForAlert===false)
    return {state:'journal-full',after:result.after,eligibleForAlert:false};
   if(decision?.id!==candidate.id||decision.status!=='prepared'||decision.revision!==1||
      typeof decision.duplicate!=='boolean'||!validKey(decision.evidenceRevision)||
      !decision.duplicate&&decision.evidenceRevision!==candidate.revision||decision.eligibleForAlert!==false)
    return block('security-first-seen-info-prepare-protocol');
   const prepared={state:'prepared',after:result.after,id:decision.id,duplicate:decision.duplicate,eligibleForAlert:false};
   if(!this.infoEnabled)return prepared;
   const core=this.core,provider=core.capture.service;
   const valid=()=>sourceReady()&&capture.quality.revision(config,from)===revision&&
    core.canRead()&&this.store.securityCore===core.capture;
   if(!valid())return deferred;
   const context=await provider.coreState(options);
   const coreStarts=provider.stats().starts;
   const epoch=context.result?.epoch;
   if(context.error||!valid()||context.result?.instance!==this.collector.instance||
      !Number.isSafeInteger(epoch)||epoch<1)return deferred;
   const stillCurrent=()=>valid()&&provider.stats().starts===coreStarts;
   const offer=await service.noveltyOffer({id:decision.id,revision:decision.evidenceRevision,expectedState},options);
   if(offer.error||!stillCurrent())return deferred;
   const frozen=offer.result;
   if(frozen?.id!==decision.id||frozen.revision!==1||frozen.evidence?.id!==decision.id||
      frozen.evidence.revision!==decision.evidenceRevision||frozen.evidence.generation!==expectedState.generation||
      frozen.evidence.ticketKey!==candidate.key)return block('security-first-seen-info-offer-protocol');
   // A previous attempt may have committed in Alert Center before losing its
   // reply. Look up that exact payload before considering a fresh insertion.
   let accepted;
   if(decision.duplicate){
    accepted=await provider.lookupFirstSeenInfo(frozen.evidence,epoch,options);
    if(accepted.error||!stillCurrent())return deferred;
   }
   if(!accepted||accepted.result===null){
    if(!stillCurrent())return deferred;
    try{accepted=await provider.firstSeenInfo(frozen.evidence,epoch,options);}
    finally{this.storageHealth?.invalidate?.();}
   }
   if(accepted.error||!stillCurrent())return deferred;
   const ack=accepted.result;
   if(ack?.eventId!==decision.id||ack.epoch!==epoch||ack.outcome!=='opened'||
      ack.receiptId!==firstSeenHash(JSON.stringify(['first-seen-receipt',candidate.id,decision.evidenceRevision,epoch]))||
      typeof ack.duplicate!=='boolean')
    return block('security-first-seen-info-provider-protocol');
   const outcome={eventId:ack.eventId,receiptId:ack.receiptId,epoch,outcome:ack.outcome};
   const saved=await write('commitInfoReceipt',{id:decision.id,revision:1,outcome});
   if(saved.error)return saved.outcome==='not-started'?deferred:block('security-first-seen-info-ack-unknown');
   if(!stillCurrent())return block('security-first-seen-info-source-changed');
   if(saved.result?.id!==decision.id||saved.result.status!=='delivered'||saved.result.revision!==2)
    return block('security-first-seen-info-ack-protocol');
   return {state:'delivered',id:decision.id,after:result.after,duplicate:ack.duplicate};
  },signal));
 }
 inspect({signal}={}){if(this.#closing||!this.allowed()||!this.#idle())return Promise.resolve({error:'security-first-seen-deferred',outcome:'not-started'});
  return this.#exclusive(()=>this.#bounded(async options=>{this.#preview=null;const before=this.#localSignature(),activity=this.#activity(),reply=await this.capture.service.status(options);this.#refresh(activity);if(reply.error)return {error:code(reply.error),outcome:reply.outcome};const s=reply.result,c=s?.context;
   if(s?.version!==1||s.schemaVersion!==7||!s.novelty||!Number.isSafeInteger(s.novelty.rows)||s.novelty.rows<0||s.novelty.rows>256||!Number.isSafeInteger(s.novelty.bytes)||s.novelty.bytes<0||s.novelty.bytes>262144||!Number.isSafeInteger(s.novelty.expired)||s.novelty.expired<0||!Number.isSafeInteger(s.unconfirmedInfoCount)||s.unconfirmedInfoCount<0||s.unconfirmedInfoCount>128||!Number.isSafeInteger(s.decisions?.rows)||s.decisions.rows<0||s.decisions.rows>128||!Number.isSafeInteger(s.decisions?.bytes)||s.decisions.bytes<0||s.decisions.bytes>524288||s.instance!==this.collector.instance||!Number.isSafeInteger(c?.generation)||c.generation<1||!Number.isSafeInteger(s.lastSequence)||s.lastSequence<0||s.nextSequence!==s.lastSequence+1||c.absence!=='unknown'||c.completeTraffic!==false||!Number.isInteger(s.entries)||s.entries<0||s.entries>8192||!Number.isInteger(s.namespaces)||s.namespaces<0||s.namespaces>768||!Number.isInteger(s.copyRows)||s.copyRows<0||s.copyRows>2304||!Number.isInteger(s.sealRows)||s.sealRows<0||s.sealRows>2304||!Number.isInteger(s.streakRows)||s.streakRows<0||s.streakRows>768||!Number.isInteger(s.recoveryRows)||s.recoveryRows<0||s.recoveryRows>128)return {error:'security-first-seen-state-invalid',outcome:'failed'};
   // Read itself changes transport counts; bind the state after this response.
   if(!this.allowed()||before!==this.#localSignature()||this.capture.stats().queued||this.capture.stats().scheduled||this.capture.buffer.stats().running)return {error:'security-first-seen-deferred',outcome:'not-started'};
   const b=this.capture.buffer.stats(),state={generation:c.generation,lastSequence:s.lastSequence},revision=createHash('sha256').update(JSON.stringify([this.#owner,randomUUID(),state,this.#signature()])).digest('hex');
   const at=this.now();
   const restart=this.infoEnabled&&s.novelty.expired>0&&s.novelty.rows===0&&s.unconfirmedInfoCount===0&&
    !b.reconciliationRequired&&!b.gapPending&&!b.queuedGroups&&!b.inFlightGroups;
   this.#preview={revision,state,range:b.lossRange??{fromMs:at,toMs:at+1},
    reason:restart?'security-first-seen-restart-info':code(b.lastError),
    expiredTickets:restart?s.novelty.expired:null,signature:this.#signature(),at};return {result:{version:1,state:'observations-only',coverage:'unknown',completeTraffic:false,eligibleForAlert:false,entries:s.entries,namespaces:s.namespaces,copyRows:s.copyRows,sealRows:s.sealRows,streakRows:s.streakRows,recoveryRows:s.recoveryRows,novelty:s.novelty,decisions:s.decisions,infoEnabled:this.infoEnabled,canRestartInfo:restart,unconfirmedInfoCount:s.unconfirmedInfoCount,generation:c.generation,lastSequence:s.lastSequence,receipt:s.receipt,cleanupCursorActive:s.cleanupCursorActive,reconciliationRequired:b.reconciliationRequired,lossRange:b.reconciliationRequired?this.#preview.range:b.lossRange,reason:b.lastError?code(b.lastError):null,revision,canReconcile:b.reconciliationRequired}};
  },signal));
 }
 recoveryAudit(request,{signal}={}){if(this.#closing||!this.allowed()||!this.#idle())return Promise.resolve({error:'security-first-seen-deferred',outcome:'not-started'});this.#preview=null;return this.#exclusive(()=>this.#bounded(async options=>{const activity=this.#activity();try{return await this.capture.service.recoveryAudit(request,options);}finally{this.#refresh(activity);}},signal));}
 reconcile(revision,{signal,expiredTickets=null}={}){
  const preview=this.#preview,restart=expiredTickets!==null;
  const validMode=restart?
   this.infoEnabled&&Number.isSafeInteger(expiredTickets)&&expiredTickets>0&&preview?.expiredTickets===expiredTickets&&
    !this.capture.buffer.stats().reconciliationRequired&&!this.capture.buffer.stats().gapPending:
   this.capture.buffer.stats().reconciliationRequired&&preview?.expiredTickets===null;
  if(this.#closing||!this.allowed()||!this.#idle())return Promise.resolve({error:'security-first-seen-deferred',outcome:'not-started'});if(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)||!preview||preview.revision!==revision||preview.signature!==this.#signature()||this.now()<preview.at||this.now()-preview.at>60000||!validMode)return Promise.resolve({error:'security-first-seen-recovery-conflict',outcome:'not-started'});
  this.#preview=null;return this.#exclusive(()=>this.#bounded(async options=>{let activity=this.#activity();const before=this.#localSignature(),token=randomUUID().replaceAll('-',''),intent={token,previewRevision:revision,expectedState:preview.state,...preview.range,reason:preview.reason,...(restart?{expiredTickets}:{})};const begun=await this.capture.service.beginRecovery(intent,options);activity=this.#refresh(activity);if(begun.error)return {error:code(begun.error),outcome:begun.outcome};let record;try{record=validateFirstSeenRecoveryRecord(begun.result);if(record.version!==(restart?2:1)||record.reason!==intent.reason||restart&&record.expiredTickets!==expiredTickets||record.token!==token||record.previewRevision!==revision||record.status!=='intent'||record.fromMs!==intent.fromMs||record.toMs!==intent.toMs||record.expectedState.generation!==preview.state.generation||record.expectedState.lastSequence!==preview.state.lastSequence)throw Error();}catch{return {error:'security-first-seen-recovery-protocol',outcome:'unknown'};}
   if(!this.allowed()||before!==this.#localSignature()||this.capture.stats().queued||this.capture.stats().scheduled||this.capture.buffer.stats().running)return {error:'security-first-seen-recovery-conflict',outcome:'not-started'};
   let result;try{result=await this.capture.reconcile({...options,expectedState:preview.state,auditToken:token,auditId:record.id,...(restart?{restartInfoRange:preview.range}:{})});}finally{this.#refresh(activity);}if(result.state==='reconciled')return {result:{version:1,reconciled:true,recoveryId:record.id,...(restart?{expiredTickets,restartedInfo:true,generation:preview.state.generation+1}:{}),coverage:'gapped',completeTraffic:false,eligibleForAlert:false}};const error=this.capture.buffer.stats().lastError;return {error:code(error),outcome:error==='security-first-seen-recovery-conflict'?'not-started':'unknown'};},signal));
 }
 close(){this.#closeTask??=(async()=>{this.#closing=true;this.#preview=null;this.sealer.stop();await this.#running;const result=await this.#bounded(options=>this.capture.close(options));this.#closed=true;if(this.store.securityFirstSeen===this.capture)this.store.securityFirstSeen=null;return result;})();return this.#closeTask;}
}
