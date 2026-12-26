import path from 'node:path';import {parentPort,workerData} from 'node:worker_threads';import {StorageHealth} from './storage-health.js';import {ClientHistoryStore} from './client-history-store.js';import {ClientHistoryAccumulator} from './client-history-accumulator.js';import {readClientProfile} from './client-history-profile.js';import {clientIdentityFail as fail} from './client-identity.js';import {encodeNetworkPacket,decodeNetworkPacket} from './network-history-protocol.js';
const {file,instance,token}=workerData;let at=workerData.initialNow,store,accumulator;
const code=e=>e.code==='ATLAS_STORAGE_PRESSURE'?'network-history-storage-pressure':/^client-history-[a-z-]+$/.test(e.code)?e.code.replace('client-history-','network-history-'):(e.errcode&255)===5?'network-history-sqlite-busy':(e.errcode&255)===13?'network-history-sqlite-full':'network-history-storage-error';
function send(id,value){let payload;try{payload=encodeNetworkPacket(value);}catch{payload=encodeNetworkPacket({error:'network-history-packet-budget'});}parentPort.postMessage({v:1,token,id,payload},[payload]);}
try{
 if(workerData.storage){const expected=path.resolve(path.dirname(workerData.storage.analyticsFile),'client-history.sqlite'),actual=path.resolve(file),same=process.platform==='win32'?expected.toLowerCase()===actual.toLowerCase():expected===actual;if(!same)fail('client-history-storage-scope');}
 const health=workerData.storage?new StorageHealth(workerData.storage.analyticsFile,workerData.storage.quotaBytes,workerData.storage.minFreeBytes):null;store=new ClientHistoryStore(file,instance,{now:()=>at,storageHealth:health});accumulator=new ClientHistoryAccumulator(store,{now:()=>at});parentPort.postMessage({v:1,token,ready:true});
}catch(error){try{store?.close({clean:false});}catch{}parentPort.postMessage({v:1,token,ready:false,error:code(error)});parentPort.close();}
if(accumulator)parentPort.on('message',message=>{let closing=false;try{
 if(message?.v!==1||message.token!==token||!Number.isSafeInteger(message.id)||!Number.isSafeInteger(message.at)||message.at<0)throw Error('protocol');at=message.at;const input=decodeNetworkPacket(message.payload);
 if(message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0)){send(message.id,{error:'network-history-cancelled'});return;}
 let result;switch(message.op){
  case 'init':result={ready:true};break;
  case 'reserve':result=store.reserveTickets();break;
  case 'ingest':result=accumulator.record(input.events,input.loss);break;
  case 'tick':result=accumulator.flush(input.force===true);break;
  case 'read':if(input.filters.view==='directory'){result=store.directory(input.filters.request);break;}accumulator.assertReadable(input.filters.fromHour,input.filters.toHour);result=input.filters.client===undefined?store.readHours(input.filters.fromHour,input.filters.toHour):store.readClientHours(input.filters.client,input.filters.fromHour,input.filters.toHour);break;
  case 'rank':{const flag=message.cancellation instanceof SharedArrayBuffer?new Int32Array(message.cancellation):null;result=readClientProfile(store,accumulator,input.filters,{groups:input.groups,now:()=>at,cancelled:()=>Boolean(flag&&Atomics.load(flag,0))});break;}
  case 'load':result=store.loadHour(input.hour);break;
  case 'prune':result={removed:store.prune()};break;
  case 'close':closing=true;accumulator.close(input.clean===true);if(accumulator.failed)fail('client-history-close-incomplete');result={closed:true};break;
  default:throw Error('protocol');
 }send(message.id,{result});
}catch(error){send(message?.id,{error:code(error)});}finally{if(closing)parentPort.close();}});
