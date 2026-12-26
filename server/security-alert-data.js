import {createHash} from 'node:crypto';
import {normalizeSecurityVolumeScope} from './security-volume.js';
import {securityGapIdentity} from './security-core-gap.js';
const fail=()=>{throw Object.assign(Error('security-alert-invalid-request'),{code:'security-alert-invalid-request'});};
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[null,Object.prototype].includes(Object.getPrototypeOf(v));
const time=v=>Number.isSafeInteger(v)&&v>=0&&v<=8.64e15;
export const isAlertKey=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fields=(v,allowed)=>{if(!plain(v)||Object.keys(v).some(k=>!allowed.includes(k)))fail();};
export function normalizeAlertListRequest(input={},instance){
 fields(input,['limit','status','scope','severity','indicator','fromMs','toMs','after']);
 const {limit=16,status='all',severity='all',indicator='all',fromMs=0,toMs=8.64e15,after=null}=input;
 if(!Number.isInteger(limit)||limit<1||limit>16||!['all','open','acknowledged','resolved'].includes(status)||!['all','info','low','medium','high'].includes(severity)||!['all','volume-increase','first-seen'].includes(indicator)||!time(fromMs)||!time(toMs)||fromMs>=toMs)fail();
 let scope=null;if(input.scope!==undefined&&input.scope!==null){const s=normalizeSecurityVolumeScope(instance,input.scope);scope={kind:s.kind,id:s.id,...(s.kind==='segment'?{revision:s.revision}:{})};}
 const query=createHash('sha256').update(JSON.stringify([status,scope,severity,indicator,fromMs,toMs])).digest('hex');
 if(after!==null){fields(after,['version','epoch','updated','key','query']);if(Object.keys(after).length!==5||after.version!==1||!Number.isSafeInteger(after.epoch)||after.epoch<1||!time(after.updated)||after.updated<fromMs||after.updated>=toMs||!isAlertKey(after.key)||after.query!==query)fail();}
 return {limit,status,scope,severity,indicator,fromMs,toMs,after,query};
}
export function normalizeAlertAuditRequest(input={}){
 fields(input,['limit','before']);const {limit=32,before=null}=input;
 if(!Number.isInteger(limit)||limit<1||limit>32||before!==null&&(!Number.isSafeInteger(before)||before<1))fail();return {limit,before};
}
export function normalizeAlertAction(input){
 fields(input,['key','action','revision','untilMs']);const {key,action,revision,untilMs=null}=input;
 if(!isAlertKey(key)||!['acknowledge','resolve','mute','unmute'].includes(action)||!Number.isSafeInteger(revision)||revision<0||(action==='mute'?!time(untilMs):untilMs!==null))fail();
 return {key,action,revision,untilMs};
}
export function validateAlertAudit(event,created){
 const corrupt=()=>{throw Object.assign(Error('security-alert-corrupt-audit'),{code:'security-alert-corrupt-audit'});};
 if(!plain(event)||!time(event.atMs)||event.atMs!==created||!Number.isSafeInteger(event.epoch)||event.epoch<1)corrupt();
 const keys=Object.keys(event).sort().join(',');
 if(event.action==='signal'){
  if(keys!=='action,actor,atMs,epoch,eventId,key,outcome'||event.actor!=='system'||!isAlertKey(event.key)||!isAlertKey(event.eventId)||!['opened','aggregated','reopened','stale','duplicate','invalidated-evidence','stale-input'].includes(event.outcome))corrupt();
 }else if(event.action==='advance-epoch'){
  if(keys!=='action,actor,atMs,epoch'||event.actor!=='system')corrupt();
 }else if(event.action==='gap-recovery-intent'){
  if(keys!=='action,actor,atMs,checkpointHash,epoch,eventId,fromMs,instance,sequence,toMs'||event.actor!=='system')corrupt();
  try{const id=securityGapIdentity({version:1,instance:event.instance,fromMs:event.fromMs,toMs:event.toMs,sequence:event.sequence,checkpointHash:event.checkpointHash,epoch:event.epoch});if(id.eventId!==event.eventId)corrupt();}catch{corrupt();}
 }else if(keys!=='action,actor,atMs,epoch,key,revision'||event.actor!=='user'||!isAlertKey(event.key)||!['acknowledge','resolve','mute','unmute','invalidate'].includes(event.action)||!Number.isSafeInteger(event.revision)||event.revision<1)corrupt();
 return event;
}
