import {normalizeVolumeRule} from './security-volume.js';
const fail=()=>{throw Object.assign(Error('security-core-invalid-status'),{code:'security-core-invalid-status'});};
const time=n=>Number.isSafeInteger(n)&&n>=0&&n<=8.64e15;
// Instance assessment only, one PK lookup <=4KiB. No population-wide maturity claim.
export function readSecurityDetectionStatus(store){
 const s=store.state();if(s.owner!==store.owner)fail();const base={version:1,epoch:s.epoch,scope:'instance',completeTraffic:false,evidence:null};
 if(store.db.prepare('SELECT from_ms FROM hot WHERE incomplete=1 AND consumed=0 LIMIT 1').get())return {...base,state:'gapped',reason:'incomplete-bucket'};
 if(!s.last_evaluation)return {...base,state:'awaiting-source',reason:'no-instance-assessment'};
 const from=s.last_evaluation-store.width,now=store.now();if(!time(from)||!time(now)||from+store.width>now||now-(from+store.width)>store.width+120000)return {...base,state:'awaiting-source',reason:'assessment-stale'};
 const saved=store.readEvaluation(from,{kind:'instance',id:store.instance}),a=saved?.assessment;
 if(!saved)return {...base,state:'awaiting-source',reason:'no-instance-assessment'};
 const c=a?.baselineCoverage,r=normalizeVolumeRule({bucketMinutes:store.bucketMinutes});
 if(a?.instance!==store.instance||a.scope?.kind!=='instance'||a.scope.id!==store.instance||a.fromMs!==from||a.toMs!==from+store.width||a.ruleKey!==JSON.stringify(r)||!['learning','gap','delayed','backfill','observed','watch','anomalous'].includes(a.state)||!c||c.completeTraffic!==false||!Number.isSafeInteger(c.samples)||c.samples<0||!Number.isInteger(c.distinctDays)||c.distinctDays<0||c.distinctDays>28||(c.firstMs!==null&&!time(c.firstMs))||(c.lastMs!==null&&!time(c.lastMs)))fail();
 const evidence={fromMs:a.fromMs,toMs:a.toMs,assessment:a.state,samples:c.samples,distinctDays:c.distinctDays,firstMs:c.firstMs,lastMs:c.lastMs,warmupDays:r.warmupDays,minSamples:r.minSamples,minDays:r.minDays,completeTraffic:false,scope:'instance',calendar:'UTC-hour-weekday-or-weekend'};
 return {...base,state:a.state==='learning'?'learning':a.state==='gap'?'gapped':['delayed','backfill'].includes(a.state)?'degraded':'observed',reason:a.reason,evidence};
}
