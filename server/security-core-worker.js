import path from 'node:path';
import {parentPort,workerData} from 'node:worker_threads';
import {SecurityCoreStore} from './security-core-store.js';
import {readSecurityDetectionStatus} from './security-core-status.js';
import {readSecurityRecoveryState} from './security-core-recovery.js';
import {SecurityCoreAccumulator} from './security-core-accumulator.js';
import {SecurityAggregationBucket} from './security-aggregation.js';
import {SecurityCoreScheduler} from './security-core-scheduler.js';
import {SecurityAlertStore} from './security-alert-store.js';
import {createSecurityAlertProviders} from './security-alert-provider.js';
import {StorageHealth} from './storage-health.js';
import {encodeNetworkPacket,decodeNetworkPacket} from './network-history-protocol.js';
const {file,instance,token}=workerData;let at=workerData.initialNow,store,accumulator,alerts,providers,scheduler;
const fail=code=>{throw Object.assign(Error(code),{code});};
const requireAlerts=()=>{if(!alerts)fail('security-core-alert-disabled');};
const code=e=>e.code==='ATLAS_STORAGE_PRESSURE'?'network-history-storage-pressure':/^security-core-[a-z-]+$/.test(e.code)?e.code.replace('security-core-','network-history-'):/^security-alert-[a-z-]+$/.test(e.code)?e.code.replace('security-','network-history-'):(e.errcode&255)===5?'network-history-sqlite-busy':(e.errcode&255)===13?'network-history-sqlite-full':'network-history-storage-error';
function send(id,value){let payload;try{payload=encodeNetworkPacket(value);}catch{payload=encodeNetworkPacket({error:'network-history-packet-budget'});}parentPort.postMessage({v:1,token,id,payload},[payload]);}
try{
 if(workerData.storage){const expected=path.resolve(path.dirname(workerData.storage.analyticsFile),'security-core.sqlite'),actual=path.resolve(file);if(process.platform==='win32'?expected.toLowerCase()!==actual.toLowerCase():expected!==actual)throw Object.assign(Error(),{code:'security-core-storage-scope'});}
 const health=workerData.storage?new StorageHealth(workerData.storage.analyticsFile,workerData.storage.quotaBytes,workerData.storage.minFreeBytes):null;
 store=new SecurityCoreStore(file,instance,{now:()=>at,bucketMinutes:workerData.limits?.bucketMinutes??5,storageHealth:health,behavior:workerData.limits?.behavior===true});
 if(workerData.limits?.alertCenter===true){
  // Derived path only; the Core path above is already confined to the analytics directory when configured.
  alerts=new SecurityAlertStore(path.join(path.dirname(file),'security-alerts.sqlite'),instance,{now:()=>at,storageHealth:health});
  providers=createSecurityAlertProviders(store,alerts);providers.synchronizeEpoch();
  scheduler=new SecurityCoreScheduler(store,{...providers,now:()=>at});
 }
 parentPort.postMessage({v:1,token,ready:true});
}catch(error){try{alerts?.close();}catch{}try{store?.close();}catch{}parentPort.postMessage({v:1,token,ready:false,error:code(error)});parentPort.close();}
if(store&&!store.closed)parentPort.on('message',message=>{let closing=false;try{
 if(message?.v!==1||message.token!==token||!Number.isSafeInteger(message.id)||!Number.isSafeInteger(message.at)||message.at<0)throw Error('protocol');at=message.at;
 const input=decodeNetworkPacket(message.payload);if(message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0)){send(message.id,{error:'network-history-cancelled'});return;}
 let result;
 switch(message.op){
  case 'init':result={ready:true};break;
  case 'reserve':result=store.reserveTickets();break;
  case 'load':{const raw=store.readHot(input.hour);if(raw){const {payload,...safe}=raw;result=safe;}else result=null;break;}
  case 'read':{
   const filters=input.filters;
   if(filters?.action==='profile'&&Object.keys(filters).sort().join(',')==='action,from,scope'){
    result=store.behavior.inspect(filters.scope,filters.from);
    break;
   }
   requireAlerts();if(!filters||typeof filters!=='object')throw Error('protocol');if(alerts.state().epoch!==store.state().epoch)fail('security-alert-epoch-context-required');
   if(filters.action==='alert'&&Object.keys(filters).sort().join(',')==='action,key')result=alerts.get(filters.key);
   else if(filters.action==='list'&&Object.keys(filters).sort().join(',')==='action,request')result=alerts.list(filters.request);
   else if(filters.action==='audit'&&Object.keys(filters).sort().join(',')==='action,request')result=alerts.auditPage(filters.request);
   else if(filters.action==='detection-status'&&Object.keys(filters).join(',')==='action')result=readSecurityDetectionStatus(store);
   else if(filters.action==='recovery-state'&&Object.keys(filters).join(',')==='action')result=readSecurityRecoveryState(store,accumulator);
   else if(filters.action==='first-seen-receipt'&&Object.keys(filters).sort().join(',')==='action,identity')result=alerts.recoverFirstSeenInfo(filters.identity);
   else if(filters.action==='core-state'&&Object.keys(filters).join(',')==='action'){const state=store.state();if(state.owner!==store.owner)fail('security-core-stale-writer');result={version:1,instance,width:store.width,epoch:state.epoch,hot:store.db.prepare('SELECT from_ms,pending,incomplete,finalized,consumed FROM hot ORDER BY from_ms LIMIT 2').all().map(row=>({fromMs:row.from_ms,pending:Boolean(row.pending),incomplete:Boolean(row.incomplete),finalized:Boolean(row.finalized),consumed:Boolean(row.consumed)}))};}
   else throw Error('protocol');break;}
  case 'write':{const b=input.entries,from=input.hour;if(!b||typeof b.action!=='string')throw Error('protocol');if(accumulator&&['begin','snapshot','discard','loss'].includes(b.action))throw Object.assign(Error(),{code:'security-core-manager-mode'});
   if(alerts&&['finalize','evaluate','evaluateBatch','acknowledge'].includes(b.action))fail('security-core-scheduler-mode');
   switch(b.action){
   case 'profile-config':
    if(from!==0||Object.keys(b).sort().join(',')!=='action,operation,revision,scope')throw Error('protocol');
    result=store.behavior.configure(b.scope,b.operation,b.revision);
    break;
   case 'ingest':accumulator??=new SecurityCoreAccumulator(store,{now:()=>at});result=accumulator.record(b.events);break;
   case 'flush':accumulator??=new SecurityCoreAccumulator(store,{now:()=>at});result=accumulator.flush({force:b.force===true});break;
   case 'abandon':accumulator??=new SecurityCoreAccumulator(store,{now:()=>at});result=accumulator.abandon(from);break;
   case 'capture-loss':if(!Number.isSafeInteger(from)||from<0||from%store.width||!Number.isSafeInteger(b.to)||b.to%store.width||from>=b.to||b.to>(Math.floor(at/store.width)+1)*store.width)fail('security-core-invalid-loss');accumulator??=new SecurityCoreAccumulator(store,{now:()=>at});accumulator.noteLoss(from,b.to);if(accumulator.loss)fail('security-core-loss-pending');result={recorded:true};break;
   case 'empty':{requireAlerts();const q=b.quality;if(!q||Object.keys(q).sort().join(',')!=='collector,coverage,fromMs,toMs'||q.fromMs!==from||q.toMs!==from+store.width||q.coverage!=='observed'||q.collector!=='ready'||at<q.toMs+120000)fail('security-core-empty-quality-required');store.range(from);
    if(store.db.prepare('SELECT 1 n FROM hot WHERE from_ms=?').get(from)||accumulator?.buffers.has(from)){result={created:false};break;}
    const bucket=new SecurityAggregationBucket({instance,fromMs:from,bucketMinutes:store.bucketMinutes});store.begin(from,1);store.writeHot(1,bucket.checkpoint());result={created:true};break;}
   case 'recover-gap':{requireAlerts();const flag=message.cancellation instanceof SharedArrayBuffer?new Int32Array(message.cancellation):null,check=()=>{if(flag&&Atomics.load(flag,0))fail('security-core-cancelled');};check();
      if(b.revision!==undefined){const preview=readSecurityRecoveryState(store,accumulator).items.find(row=>row.fromMs===from);if(!preview?.eligible||preview.revision!==b.revision)fail('security-core-recovery-conflict');}
      const ticket=store.prepareGap(from,{expectedRevision:b.revision}),buffer=accumulator?.buffers.get(from);if(buffer){buffer.invalid=true;buffer.dirty=false;}check();providers.synchronizeEpoch();check();
    const receipt=alerts.recordGapIntent(ticket);check();result={...store.acknowledgeGap(ticket,receipt),intentDuplicate:receipt.duplicate};accumulator?.buffers.delete(from);scheduler.cursor=null;break;}
   case 'begin':result=store.begin(from,b.sequence);break;
   case 'snapshot':if(b.checkpoint?.fromMs!==from)throw Object.assign(Error(),{code:'security-core-bucket-range'});result=store.writeHot(b.sequence,b.checkpoint);break;
   case 'finalize':result=store.finalize(from,b.quality);break;
   case 'evaluate':result=store.evaluate(from,b.scope,b.controls);break;
   case 'evaluateBatch':{const flag=message.cancellation instanceof SharedArrayBuffer?new Int32Array(message.cancellation):null;result=store.evaluateBatch(from,b.items,{rule:b.controls?.rule??{},cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});break;}
   case 'step':{requireAlerts();const quality=b.controls?.quality;
    if(quality&&Object.keys(quality).sort().join(',')!=='collector,coverage,fromMs,toMs')fail('security-core-quality-required');
    scheduler.accumulator=accumulator;
    scheduler.qualityForBucket=(start,end)=>quality?.fromMs===start&&quality?.toMs===end?{coverage:quality.coverage,collector:quality.collector}:null;
    const flag=message.cancellation instanceof SharedArrayBuffer?new Int32Array(message.cancellation):null;
    result=scheduler.step({rule:b.controls?.rule??{},cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});break;
   }
   case 'alert-first-seen':
   case 'alert-first-seen-lookup':
    requireAlerts();
    if(Object.keys(b).sort().join(',')!=='action,epoch,evidence')throw Error('protocol');
    if(message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0))fail('security-core-cancelled');
    result=providers.firstSeenInfo(b.evidence,b.epoch,{lookupOnly:b.action==='alert-first-seen-lookup'});
    break;
   case 'alert-transition':requireAlerts();result=alerts.transition(b.key,b.transition,b.controls);break;
   case 'alert-prune':requireAlerts();result=alerts.prune();break;
   case 'acknowledge':result=store.acknowledge(from,b.controls);break;
   case 'loss':result=store.noteLoss(from,b.to)??{recorded:true};break;
   case 'discard':result=store.discard(from);break;
   case 'prune':result=store.prune();break;
   default:throw Error('protocol');
  }if(providers)providers.synchronizeEpoch();break;}
  case 'close':closing=true;try{if(accumulator)accumulator.close(input.clean===true);else store.close({clean:input.clean===true});result={closed:true};}finally{alerts?.close();}break;
  default:throw Error('protocol');
 }send(message.id,{result});
}catch(error){send(message?.id,{error:code(error)});}finally{if(closing)parentPort.close();}});
