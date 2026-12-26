import {validateFirstSeenDecisionEvidence} from './security-first-seen-decisions.js';
import {createHash} from 'node:crypto';
import {normalizeVolumeRule,normalizeSecurityVolumeBucket,normalizeSecurityVolumeScope} from './security-volume.js';
export const ALERT_LIFECYCLE_LIMITS=Object.freeze({cooldownMs:1800000,maxMuteMs:30*86400000,bytes:8192});
const L=ALERT_LIFECYCLE_LIMITS,hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),fail=code=>{throw Object.assign(Error(code),{code});},count=n=>Number.isSafeInteger(n)&&n>=0;
const timestamp=n=>count(n)&&n<=8.64e15;
const frozen=value=>JSON.parse(JSON.stringify(value));
// Lookup identity requires no traffic sample, baseline or fabricated assessment.
export function volumeAlertKey(instance,scope,rule={}){
 const s=normalizeSecurityVolumeScope(instance,scope),r=normalizeVolumeRule(rule);
 return hash([instance,s.kind,s.id,s.revision??null,JSON.stringify(r),'volume-increase']);
}
// First M2A signal only. Country/entropy alone can never enter as a High alert here.
export function volumeAlertSignal(a,epoch){
 const rule=normalizeVolumeRule(a?.rule),b=normalizeSecurityVolumeBucket({instance:a?.instance,scope:a?.scope,fromMs:a?.fromMs,toMs:a?.toMs,queries:a?.observed,blocked:null,nxdomain:null,coverage:'observed',collector:'ready',acquisition:'live',closed:true},rule);
 const c=a.baselineCoverage;
 if(!count(epoch)||epoch<1||a.state!=='anomalous'||a.candidate!==true||a.severity!=='medium'||a.source!=='local-robust-ewma-volume'||a.ruleKey!==JSON.stringify(rule)||a.streak!==rule.consecutive||!Number.isFinite(a.expected)||a.expected<0||a.expected>Number.MAX_SAFE_INTEGER||a.observed-a.expected<rule.minDelta||a.observed<a.expected*rule.factor||!c||!count(c.samples)||!count(c.distinctDays)||c.distinctDays>28||c.samples<rule.minSamples||c.distinctDays<rule.minDays||c.completeTraffic!==false||!timestamp(c.firstMs)||!timestamp(c.lastMs)||c.firstMs>c.lastMs||c.lastMs>b.fromMs||b.fromMs-c.firstMs<rule.warmupDays*86400000)fail('security-alert-invalid-evidence');
 const key=volumeAlertKey(b.instance,b.scope,rule),eventId=hash([key,epoch,b.fromMs,b.toMs]);
 const evidence={observed:b.queries,expected:a.expected,delta:b.queries-a.expected,fromMs:b.fromMs,toMs:b.toMs,baselineCoverage:{samples:c.samples,distinctDays:c.distinctDays,firstMs:c.firstMs,lastMs:c.lastMs,completeTraffic:false}};
 const signal={key,eventId,instance:b.instance,scope:b.scope,ruleKey:JSON.stringify(rule),epoch,indicator:'volume-increase',severity:'medium',evidence};
 if(Buffer.byteLength(JSON.stringify(signal))>4096)fail('security-alert-evidence-budget');return signal;
}
export function firstSeenInfoRecord(input,epoch,now){
 const e=validateFirstSeenDecisionEvidence(input);
 if(!count(epoch)||epoch<1||!timestamp(now)||now<e.toMs+120000)fail('security-alert-invalid-time');
 return {
  version:1,key:hash(['first-seen-info',e.instance,e.id]),instance:e.instance,scope:e.namespace.scope,
  ruleKey:JSON.stringify({version:1,requiredWindows:e.requiredWindows}),indicator:'first-seen',severity:'info',
  epoch,status:'open',evidenceState:'current',revision:0,firstMs:now,lastMs:now,count:1,episode:1,
  peakObserved:1,lastEventFrom:e.fromMs,lastEventId:e.id,lastFingerprint:e.revision,
  lastNotificationQueuedAtMs:null,muteUntilMs:null,latest:e
 };
}
function validate(record){
 if(!record||record.version!==1||!/^[a-f0-9]{64}$/.test(record.key)||!['open','acknowledged','resolved'].includes(record.status)||!['current','invalidated'].includes(record.evidenceState)||!count(record.revision)||!count(record.epoch)||record.epoch<1||!count(record.count)||record.count<1||!count(record.episode)||record.episode<1||!timestamp(record.firstMs)||!timestamp(record.lastMs)||record.firstMs>record.lastMs||!count(record.peakObserved)||!timestamp(record.lastEventFrom)||!/^[a-f0-9]{64}$/.test(record.lastEventId)||!/^[a-f0-9]{64}$/.test(record.lastFingerprint)||record.muteUntilMs!==null&&!timestamp(record.muteUntilMs)||record.lastNotificationQueuedAtMs!==null&&!timestamp(record.lastNotificationQueuedAtMs)||Buffer.byteLength(JSON.stringify(record))>L.bytes)fail('security-alert-invalid-record');
 const keys='version key instance scope ruleKey indicator severity epoch status evidenceState revision firstMs lastMs count episode peakObserved lastEventFrom lastEventId lastFingerprint lastNotificationQueuedAtMs muteUntilMs latest'.split(' ');
 if(Object.keys(record).length!==keys.length||keys.some(k=>!Object.hasOwn(record,k))||typeof record.ruleKey!=='string'||record.ruleKey.length>1024||record.episode>record.count||record.lastNotificationQueuedAtMs!==null&&record.lastNotificationQueuedAtMs>record.lastMs)fail('security-alert-invalid-record');
 if(record.indicator==='first-seen'){
  const initial=firstSeenInfoRecord(record.latest,record.epoch,record.firstMs);
  for(const field of Object.keys(initial)){
   if(['status','evidenceState','revision','lastMs','muteUntilMs'].includes(field))continue;
   if(JSON.stringify(record[field])!==JSON.stringify(initial[field]))fail('security-alert-invalid-record');
  }
  return record;
 }
 if(record.indicator!=='volume-increase'||record.severity!=='medium')fail('security-alert-invalid-record');
 let rule;try{rule=normalizeVolumeRule(JSON.parse(record.ruleKey));}catch{fail('security-alert-invalid-record');}
 const e=record.latest;if(!e||Object.keys(e).sort().join(',')!=='baselineCoverage,delta,expected,fromMs,observed,toMs')fail('security-alert-invalid-record');const signal=volumeAlertSignal({instance:record.instance,scope:record.scope,rule,ruleKey:record.ruleKey,fromMs:e?.fromMs,toMs:e?.toMs,observed:e?.observed,expected:e?.expected,baselineCoverage:e?.baselineCoverage,state:'anomalous',candidate:true,severity:'medium',source:'local-robust-ewma-volume',streak:rule.consecutive},record.epoch);
 if(record.key!==signal.key||record.lastEventId!==signal.eventId||record.lastEventFrom!==e.fromMs||record.lastFingerprint!==hash(signal)||record.peakObserved<e.observed||e.delta!==signal.evidence.delta||record.lastMs<e.toMs)fail('security-alert-invalid-record');
 return record;
}
const commit=(record,patch)=>{if(record.revision===Number.MAX_SAFE_INTEGER)fail('security-alert-revision-budget');return validate({...frozen(record),...patch,revision:record.revision+1});};
export function validateVolumeAlertRecord(record){return validate(record);}
export function reduceVolumeAlert(record,assessment,epoch,now){
 if(!timestamp(now))fail('security-alert-invalid-time');const s=volumeAlertSignal(assessment,epoch);if(now<s.evidence.toMs)fail('security-alert-future-evidence');
 if(record===null){const next={version:1,key:s.key,instance:s.instance,scope:s.scope,ruleKey:s.ruleKey,indicator:s.indicator,severity:s.severity,epoch:s.epoch,status:'open',evidenceState:'current',revision:0,firstMs:now,lastMs:now,count:1,episode:1,peakObserved:s.evidence.observed,lastEventFrom:s.evidence.fromMs,lastEventId:s.eventId,lastFingerprint:hash(s),lastNotificationQueuedAtMs:null,muteUntilMs:null,latest:s.evidence};return {record:validate(next),outcome:'opened'};}
 validate(record);if(record.key!==s.key)fail('security-alert-key-mismatch');if(now<record.lastMs)fail('security-alert-clock-regression');
 if(s.epoch<record.epoch||s.epoch===record.epoch&&s.evidence.fromMs<record.lastEventFrom)return {record:frozen(record),outcome:'stale'};
 if(s.eventId===record.lastEventId){if(hash(s)!==record.lastFingerprint)fail('security-alert-event-conflict');return {record:frozen(record),outcome:'duplicate'};}
 if(s.epoch===record.epoch&&record.evidenceState==='invalidated')return {record:frozen(record),outcome:'invalidated-evidence'};
 if(record.count===Number.MAX_SAFE_INTEGER||record.episode===Number.MAX_SAFE_INTEGER)fail('security-alert-count-budget');
 const reopened=record.status==='resolved'||s.epoch>record.epoch;
 return {record:commit(record,{epoch:s.epoch,status:reopened?'open':record.status,evidenceState:'current',lastMs:now,count:record.count+1,episode:record.episode+(reopened?1:0),peakObserved:Math.max(record.peakObserved,s.evidence.observed),lastEventFrom:s.evidence.fromMs,lastEventId:s.eventId,lastFingerprint:hash(s),latest:s.evidence}),outcome:reopened?'reopened':'aggregated'};
}
export function transitionVolumeAlert(record,action,{revision,now,untilMs=null}={}){
 validate(record);if(revision!==record.revision)fail('security-alert-revision-conflict');if(!timestamp(now)||now<record.lastMs)fail('security-alert-invalid-time');
 let patch={};switch(action){
  case 'acknowledge':if(record.status!=='open')fail('security-alert-invalid-transition');patch.status='acknowledged';break;
  case 'resolve':if(record.status==='resolved')fail('security-alert-invalid-transition');patch.status='resolved';break;
  case 'mute':if(!timestamp(untilMs)||untilMs<=now||untilMs-now>L.maxMuteMs)fail('security-alert-invalid-mute');patch.muteUntilMs=untilMs;break;
  case 'unmute':patch.muteUntilMs=null;break;
  case 'invalidate':patch.evidenceState='invalidated';break;
  case 'notification-queued':if(!volumeNotificationEligible(record,now))fail('security-alert-notification-suppressed');patch.lastNotificationQueuedAtMs=now;break;
  default:fail('security-alert-invalid-transition');
 }
 return commit(record,{...patch,lastMs:now});
}
export function volumeNotificationEligible(record,now){validate(record);if(!timestamp(now)||now<record.lastMs)fail('security-alert-invalid-time');return record.indicator==='volume-increase'&&record.status!=='resolved'&&record.evidenceState==='current'&&(record.muteUntilMs===null||now>=record.muteUntilMs)&&(record.lastNotificationQueuedAtMs===null||now-record.lastNotificationQueuedAtMs>=L.cooldownMs);}
export function volumeAlertBlocksLearning(record,epoch){validate(record);return record.indicator==='volume-increase'&&record.epoch===epoch&&record.evidenceState==='current'&&record.status!=='resolved';}
