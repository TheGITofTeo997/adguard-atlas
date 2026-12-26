import {createNetworkHistoryService} from './network-history-service.js';
// Reuse the reviewed one-active/one-queued transport, watchdog and exit-before-restart contract.
// Every Security Core mutation is transported as 'write', including evaluation/learning.
export function createSecurityCoreService({file,instance,enabled=false,mode,available=()=>false,now=Date.now,deadlineMs=2000,bucketMinutes=5,alertCenter=false,behavior=false,storage=null,workerUrl=new URL('./security-core-worker.js',import.meta.url)}={}){
 const bridge=createNetworkHistoryService({file,instance,enabled,geographyEnabled:true,mode,available,now,deadlineMs,limits:{bucketMinutes,alertCenter:alertCenter===true,behavior:behavior===true},storage,workerUrl});
 const translate=async promise=>{const value=await promise;return value.error?{...value,error:value.error.replace(/^network-history-/,'security-core-')}:value;};
 const mutate=(action,from,data={},options)=>translate(bridge.writeHour(from,{action,...data},options));
 const withAlerts=fn=>(...args)=>alertCenter===true?fn(...args):Promise.resolve({error:'security-core-alert-disabled',outcome:'not-started'});
 const withProfiles=fn=>(...args)=>behavior===true?fn(...args):Promise.resolve({error:'security-core-profile-disabled',outcome:'not-started'});
 return {
  inspectProfile:withProfiles((scope,from,options)=>translate(bridge.read({action:'profile',scope,from},options))),
  configureProfile:withProfiles((scope,operation,revision,options)=>mutate('profile-config',0,{scope,operation,revision},options)),
  start:options=>translate(bridge.start(options)),reserveTickets:options=>translate(bridge.reserveTickets(options)),
  begin:(from,sequence,options)=>mutate('begin',from,{sequence},options),writeHot:(from,sequence,checkpoint,options)=>mutate('snapshot',from,{sequence,checkpoint},options),
  ingest:(events,options)=>mutate('ingest',0,{events},options),flush:({force=false,signal}={})=>mutate('flush',0,{force},{signal}),
  abandon:(from,options)=>mutate('abandon',from,{},options),
  captureLoss:(from,to,options)=>mutate('capture-loss',from,{to},options),
  finalize:(from,quality,options)=>mutate('finalize',from,{quality},options),evaluate:(from,scope,controls,options)=>mutate('evaluate',from,{scope,controls},options),
  evaluateBatch:(from,items,controls={},options)=>mutate('evaluateBatch',from,{items,controls},options),
  step:withAlerts((controls={},options)=>mutate('step',0,{controls},options)),
  getAlert:withAlerts((key,options)=>translate(bridge.read({action:'alert',key},options))),
  coreState:withAlerts(options=>translate(bridge.read({action:'core-state'},options))),
  detectionStatus:withAlerts(options=>translate(bridge.read({action:'detection-status'},options))),
  recoveryState:withAlerts(options=>translate(bridge.read({action:'recovery-state'},options))),
  ensureEmpty:withAlerts((from,quality,options)=>mutate('empty',from,{quality},options)),
  recoverGap:withAlerts((from,{revision,signal}={})=>mutate('recover-gap',from,revision===undefined?{}:{revision},{signal})),
  listAlerts:withAlerts((request={},options)=>translate(bridge.read({action:'list',request},options))),
  alertAudit:withAlerts((request={},options)=>translate(bridge.read({action:'audit',request},options))),
  firstSeenInfo:withAlerts((evidence,epoch,options)=>mutate('alert-first-seen',0,{evidence,epoch},options)),
  recoverFirstSeenInfo:withAlerts((identity,options)=>translate(bridge.read({action:'first-seen-receipt',identity},options))),
  lookupFirstSeenInfo:withAlerts((evidence,epoch,options)=>mutate('alert-first-seen-lookup',0,{evidence,epoch},options)),
  transitionAlert:withAlerts((key,action,controls,options)=>mutate('alert-transition',0,{key,transition:action,controls},options)),
  pruneAlerts:withAlerts(options=>mutate('alert-prune',0,{},options)),
  acknowledge:(from,controls={},options)=>mutate('acknowledge',from,{controls},options),noteLoss:(from,to,options)=>mutate('loss',from,{to},options),
  discard:(from,options)=>mutate('discard',from,{},options),prune:options=>mutate('prune',0,{},options),
  readHot:(from,options)=>translate(bridge.loadHour(from,options)),stats:bridge.stats,close:options=>translate(bridge.close(options))};
}
