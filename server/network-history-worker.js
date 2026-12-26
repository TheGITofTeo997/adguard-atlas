import { NetworkHistoryAccumulator } from './network-history-accumulator.js';
import { parentPort, workerData } from 'node:worker_threads';
import { NetworkHistoryStore, NetworkHistoryError, NETWORK_HOUR } from './network-history-store.js';
import { heatmapNetworkHistory } from './network-history-heatmap.js';
import { rankNetworkHistory } from './network-history-ranking.js';
import { readNetworkCountries } from './network-history-countries.js';
import { readNetworkHistory } from './network-history-reader.js';
import { StorageHealth } from './storage-health.js';
import { encodeNetworkPacket, decodeNetworkPacket } from './network-history-protocol.js';
const {file,instance,token,limits,storage}=workerData;
let at=workerData.initialNow,store,accumulator;
function code(error){
 if(error instanceof NetworkHistoryError)return error.code;
 if(error instanceof TypeError||error instanceof SyntaxError)return 'network-history-invalid-request';
 const sqlite=Number.isInteger(error?.errcode)?error.errcode&255:null;
 return sqlite===5?'network-history-sqlite-busy':sqlite===13?'network-history-sqlite-full':'network-history-storage-error';
}
function send(id,value){
 let payload;try{payload=encodeNetworkPacket(value);}catch{payload=encodeNetworkPacket({error:'network-history-packet-budget'});}
 parentPort.postMessage({v:1,token,id,payload},[payload]);
}
try{
 const storageHealth=storage?new StorageHealth(storage.analyticsFile,storage.quotaBytes,storage.minFreeBytes):null;
 store=new NetworkHistoryStore(file,{instance,limits,storageHealth,now:()=>at});
 accumulator=new NetworkHistoryAccumulator(store,{now:()=>at});
 parentPort.postMessage({v:1,token,ready:true});
}catch(error){parentPort.postMessage({v:1,token,ready:false,error:code(error)});parentPort.close();}
if(store)parentPort.on('message',message=>{
 let closing=false;
 try{
  if(message?.v!==1||message.token!==token||!Number.isSafeInteger(message.id)||!Number.isSafeInteger(message.at)||message.at<0)throw TypeError('Invalid request');
  at=message.at;const input=decodeNetworkPacket(message.payload);
  const cancelled=()=>message.cancellation instanceof SharedArrayBuffer&&Atomics.load(new Int32Array(message.cancellation),0)!==0;
  if(cancelled()){send(message.id,{error:'network-history-cancelled'});return;}
  let result;
  switch(message.op){
   case 'init':result={ready:true};break;
   case 'ingest':result=accumulator.record(input.events,input.loss);break;
   case 'tick':result=accumulator.flush(input.force===true);break;
   case 'write':result=store.writeHour(input.hour,input.entries,input.options);break;
   case 'pending':store.markPending(input.hour);result={marked:true};break;
   case 'countries':result=readNetworkCountries(file,input.filters,{now:()=>at,limits,cancelled});break;
   case 'heatmap':result=heatmapNetworkHistory(readNetworkHistory(file,input.filters,{now:()=>at,limits,cancelled}),{cancelled});break;
   case 'rank':result=rankNetworkHistory(readNetworkHistory(file,input.filters,{now:()=>at,limits,cancelled}),{groups:input.groups,cancelled});break;
   case 'read':result=readNetworkHistory(file,input.filters,{now:()=>at,limits,cancelled});break;
   case 'load':result=readNetworkHistory(file,{instance,fromMs:input.hour*NETWORK_HOUR,toMs:(input.hour+1)*NETWORK_HOUR},{now:()=>at,limits,cancelled,allowCurrent:true});break;
   case 'prune':result=store.prune(input);break;
   case 'close':closing=true;accumulator.close(input.clean===true);result={closed:true};break;
   default:throw TypeError('Unsupported request');
  }
  send(message.id,{result});
 }catch(error){send(message?.id,{error:code(error)});}
 finally{if(closing)parentPort.close();}
});
