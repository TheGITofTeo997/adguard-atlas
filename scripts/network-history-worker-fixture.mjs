import { NetworkHistoryStore } from '../server/network-history-store.js';
import { parentPort, workerData, threadId } from 'node:worker_threads';
import { encodeNetworkPacket, decodeNetworkPacket, NETWORK_PACKET_BYTES } from '../server/network-history-protocol.js';
const mode=(await import('node:path')).default.basename(workerData.file,'.sqlite');
let store;
parentPort.postMessage({v:1,token:workerData.token,ready:true});
parentPort.on('message',message=>{
 const reply=value=>{
  const payload=encodeNetworkPacket({result:value});
  parentPort.postMessage({v:1,token:mode==='bad-token'&&message.op!=='init'?'wrong':workerData.token,id:mode==='wrong-id'&&message.op!=='init'?message.id+10:message.id,payload},[payload]);
 };
 const input=decodeNetworkPacket(message.payload);
 if(message.op==='init'){reply({ready:true});return;}
 if(message.op==='close'){reply({closed:true});if(mode==='stall-close')setInterval(()=>{},1000);else parentPort.close();return;}
 if(mode==='crash'){process.exit(17);}
 if(mode==='commit-exit'){
  store??=new NetworkHistoryStore(workerData.file,{instance:workerData.instance,now:()=>message.at});
  store.writeHour(input.hour,input.entries,input.options);process.exit(19);
 }
 if(mode==='stall'){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);return;}
 if(mode==='oversize'){const payload=new ArrayBuffer(NETWORK_PACKET_BYTES+1);parentPort.postMessage({v:1,token:workerData.token,id:message.id,payload},[payload]);return;}
 if(mode==='delay'){setTimeout(()=>reply({op:message.op,threadId}),100);return;}
 reply({op:message.op,threadId});
});
