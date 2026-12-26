import {parentPort,workerData} from 'node:worker_threads';import {SecurityFirstSeenStore} from './security-first-seen-store.js';import {loadBundledPublicSuffixList} from './security-public-suffix.js';import {StorageHealth} from './storage-health.js';import {encodeNetworkPacket,decodeNetworkPacket} from './network-history-protocol.js';
const {file,instance,token}=workerData;let at=workerData.initialNow,store,psl=null,pslState='not-requested';
const fail=code=>{throw Object.assign(Error(code),{code});},keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===expected;
const code=e=>e.code==='ATLAS_STORAGE_PRESSURE'?'network-history-storage-pressure':/^security-first-seen-[a-z-]+$/.test(e.code)?e.code.replace('security-first-seen-','network-history-'):(e.errcode&255)===5?'network-history-sqlite-busy':(e.errcode&255)===13?'network-history-sqlite-full':'network-history-storage-error';
function send(id,value){let payload;try{payload=encodeNetworkPacket(value);}catch{payload=encodeNetworkPacket({error:'network-history-packet-budget'});}parentPort.postMessage({v:1,token,id,payload},[payload]);}
try{
 if(workerData.limits?.pslEnabled===true){try{psl=loadBundledPublicSuffixList();pslState='available';}catch{pslState='unavailable';}}
 const storage=workerData.storage,health=storage?new StorageHealth(storage.analyticsFile,storage.quotaBytes,storage.minFreeBytes):null;store=new SecurityFirstSeenStore({file,instance,retentionDays:workerData.limits?.retentionDays??28,infoEnabled:workerData.limits?.infoEnabled===true,now:()=>at,storageHealth:health,psl});parentPort.postMessage({v:1,token,ready:true});
}catch(e){try{store?.close();}catch{}parentPort.postMessage({v:1,token,ready:false,error:code(e)});parentPort.close();}
if(store&&!store.closed)parentPort.on('message',message=>{let closing=false;try{
 if(message?.v!==1||message.token!==token||!Number.isSafeInteger(message.id)||!Number.isSafeInteger(message.at)||message.at<0)throw Error('protocol');at=message.at;const input=decodeNetworkPacket(message.payload),flag=message.cancellation instanceof SharedArrayBuffer?new Int32Array(message.cancellation):null,check=()=>{if(flag&&Atomics.load(flag,0))fail('security-first-seen-cancelled');};check();let result;
 switch(message.op){
  case 'init':result={ready:true};break;
  case 'read':{store.fence();const f=input.filters;
   if(keys(f,'action')&&f.action==='status')result={...store.snapshot(),psl:{state:pslState,...(psl?psl.stats():{})}};
   else if(keys(f,'action')&&f.action==='receipt'){const r=store.receipt();result=r?{sequence:r.sequence,committedAtMs:r.committedAtMs,value:r.value}:null;}
   else if(keys(f,'action,namespace,value')&&f.action==='get')result=store.get(f.namespace,f.value);
   else if(keys(f,'action,fromMs,namespace')&&f.action==='copyWindow')result=store.copyWindow(f.namespace,f.fromMs);
   else if(keys(f,'action,fromMs,namespace')&&f.action==='windowSeal')result=store.windowSeal(f.namespace,f.fromMs);
   else if(keys(f,'action,namespace')&&f.action==='windowStreak')result=store.windowStreak(f.namespace);
   else if(keys(f,'action,request')&&f.action==='windowWarmup')result=store.windowWarmup(f.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(f,'action,request')&&f.action==='unconfirmedInfo'&&keys(f.request,'after'))result=store.unconfirmedInfo(f.request);
   else if(keys(f,'action,request')&&f.action==='noveltyOffer')result=store.noveltyOffer(f.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(f,'action,request')&&f.action==='assessNovelty')result=store.assessNovelty(f.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(f,'action,request')&&f.action==='recoveryAudit')result=store.recoveryAudit(f.request);
   else fail('security-first-seen-invalid-request');break;}
  case 'write':{const b=input.entries;if(input.hour!==0)fail('security-first-seen-invalid-request');
   if(keys(b,'action,batch')&&b.action==='observe')result=store.observeBatch(b.batch,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if((keys(b,'action,from,to')||keys(b,'action,expectedState,from,to')||keys(b,'action,auditToken,expectedState,from,to'))&&b.action==='gap')result=store.noteGap(b.from,b.to,{expectedState:b.expectedState,auditToken:b.auditToken,cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='selectNovelty')result=store.selectNovelty(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='reconcileInfoReceipt')result=store.reconcileInfoReceipt(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='commitInfoReceipt')result=store.commitInfoReceipt(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='prepareNovelty')result=store.prepareNovelty(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='seal')result=store.sealWindow(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action,request')&&b.action==='beginRecovery')result=store.beginRecovery(b.request,{cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});
   else if(keys(b,'action')&&b.action==='prune')result=store.prune();
   else fail('security-first-seen-invalid-request');check();break;}
  case 'close':closing=true;store.close();result={closed:true};break;
  default:fail('security-first-seen-invalid-request');
 }send(message.id,{result});if(closing)parentPort.close();
}catch(e){send(message?.id,{error:code(e)});if(closing){try{store.close();}catch{}parentPort.close();}}});
