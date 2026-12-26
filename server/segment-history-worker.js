import path from 'node:path';
import { StorageHealth } from './storage-health.js';
import { segmentHistoryFail as fail } from './segment-history-data.js';
import { parentPort,workerData } from 'node:worker_threads';
import { SegmentHistoryStore } from './segment-history-store.js';
import { SegmentHistoryAccumulator } from './segment-history-accumulator.js';
import { readSegmentDashboard } from './segment-history-ranking.js';
import { encodeNetworkPacket,decodeNetworkPacket } from './network-history-protocol.js';
const {file,instance,token}=workerData;let at=workerData.initialNow,store,accumulator;
function code(error){if(error.code==='ATLAS_STORAGE_PRESSURE')return 'network-history-storage-pressure';if(/^segment-history-[a-z-]+$/.test(error.code))return error.code.replace('segment-history-','network-history-');const n=error.errcode&255;return n===5?'network-history-sqlite-busy':n===13?'network-history-sqlite-full':'network-history-storage-error';}
function send(id,value){let payload;try{payload=encodeNetworkPacket(value);}catch{payload=encodeNetworkPacket({error:'network-history-packet-budget'});}parentPort.postMessage({v:1,token,id,payload},[payload]);}
try{if(workerData.storage){const expected=path.resolve(path.dirname(workerData.storage.analyticsFile),'segment-history.sqlite'),actual=path.resolve(file),same=process.platform==='win32'?expected.toLowerCase()===actual.toLowerCase():expected===actual;if(!same)fail('segment-history-storage-scope');}const health=workerData.storage?new StorageHealth(workerData.storage.analyticsFile,workerData.storage.quotaBytes,workerData.storage.minFreeBytes):null;store=new SegmentHistoryStore(file,instance,{now:()=>at,storageHealth:health});accumulator=new SegmentHistoryAccumulator(store,{now:()=>at});parentPort.postMessage({v:1,token,ready:true});}
catch(error){parentPort.postMessage({v:1,token,ready:false,error:code(error)});parentPort.close();}
if(accumulator)parentPort.on('message',message=>{
 let closing=false;try{
  if(message?.v!==1||message.token!==token||!Number.isSafeInteger(message.id)||!Number.isSafeInteger(message.at)||message.at<0)throw Error('protocol');
  at=message.at;const input=decodeNetworkPacket(message.payload);
  if(message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0)){send(message.id,{error:'network-history-cancelled'});return;}
  let result;switch(message.op){
   case 'init':result={ready:true};break;
   case 'reserve':result=store.reserveTickets();break;
   case 'ingest':result=accumulator.record(input.events,input.loss);break;
   case 'tick':result=accumulator.flush(input.force===true);break;
   case 'read':accumulator.assertReadable(input.filters.fromHour,input.filters.toHour);result=store.readHours(input.filters.fromHour,input.filters.toHour);break;
   case 'rank':result=readSegmentDashboard(store,accumulator,input.filters,{groups:input.groups,now:()=>at,cancelled:()=>message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0)!==0});break;
   case 'load':result=store.loadHour(input.hour);break;
   case 'prune':result={removed:store.prune()};break;
   case 'close':closing=true;accumulator.close(input.clean===true);if(accumulator.failed)fail('segment-history-close-incomplete');result={closed:true};break;
   default:throw Error('protocol');
  }send(message.id,{result});
 }catch(error){send(message?.id,{error:code(error)});}finally{if(closing)parentPort.close();}
});
