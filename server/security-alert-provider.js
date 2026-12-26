import {volumeAlertKey} from './security-alert-lifecycle.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
// Local serialized worker adapter only. No quality provider, timers, network or runtime construction.
// Core evaluation and AlertStore delivery are separate commits; only durable delivery permits ack.
export function createSecurityAlertProviders(core,alerts){
 if(core.instance!==alerts.instance)fail('security-alert-provider-instance');
 const synchronize=()=>{
  const c=core.state(),a=alerts.state();
  if(c.owner!==core.owner||a.owner!==alerts.owner)fail('security-alert-provider-stale-writer');
  if(a.epoch>c.epoch)fail('security-alert-provider-epoch-ahead');
  if(a.epoch<c.epoch)alerts.advanceEpoch(c.epoch);
  return c.epoch;
 };
 return {
  synchronizeEpoch:synchronize,
  firstSeenInfo(evidence,expectedEpoch,{lookupOnly=false}={}){
   const epoch=synchronize();
   if(!lookupOnly&&expectedEpoch!==epoch)fail('security-alert-provider-epoch-changed');
   return alerts.firstSeenInfo(evidence,expectedEpoch,{lookupOnly});
  },
  unresolvedForScope(scope,fromMs,rule={}){
   const epoch=synchronize(),key=volumeAlertKey(core.instance,scope,rule);
   if(!Number.isSafeInteger(fromMs)||fromMs<0||fromMs%core.width)fail('security-alert-provider-context');
   return alerts.unresolved(key,epoch);
  },
  onEvaluation({fromMs,scope,epoch,result}){
   if(synchronize()!==epoch)fail('security-alert-provider-epoch-changed');
   const assessment=result?.assessment;
   // PK lookup <=4KiB, no checkpoint/raw scan or open reader across the second DB commit.
   const saved=core.readEvaluation(fromMs,scope,{rule:assessment?.rule,epoch});
   if(!saved||JSON.stringify(saved.assessment)!==JSON.stringify(assessment)||saved.trained!==result.trained||saved.trainingReason!==result.trainingReason)fail('security-alert-provider-uncommitted-evaluation');
   if(assessment.state==='anomalous')alerts.deliver(assessment,epoch);
   // Non-alert outcomes are already durable in Core. Never fabricate an AlertStore receipt for them.
   if(synchronize()!==epoch)fail('security-alert-provider-epoch-changed');
   return true;
  }
 };
}
