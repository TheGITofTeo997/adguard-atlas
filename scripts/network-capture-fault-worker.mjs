// Test-only wrapper: production accumulator/store/protocol, one injected fault.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { decodeNetworkPacket } from '../server/network-history-protocol.js';
const mode=path.basename(workerData.file,'.sqlite'),marker=workerData.file+'.faulted';
let operation,inject=false;
parentPort.on('message',message=>{
 operation=message.op;inject=false;
 const target=mode==='lost-ingest'?'ingest':'rank';
 if(operation!==target||fs.existsSync(marker))return;
 fs.writeFileSync(marker,'fixture fault admitted');inject=true;
 if(mode==='lost-ingest')return;
 fs.writeFileSync(workerData.file+'.entered','rank running');
 if(mode==='stall-rank')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
 if(mode==='barrier-rank'){
  const end=Date.now()+4000;
  while(!fs.existsSync(workerData.file+'.release')){
   if(Date.now()>end)throw Error('Synthetic rank barrier not released');
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
  }
 }
});
const post=parentPort.postMessage.bind(parentPort);
parentPort.postMessage=(message,...args)=>{
 if(inject&&mode==='lost-ingest'&&operation==='ingest'&&message.payload){
  const reply=decodeNetworkPacket(message.payload);
  if(reply.result?.accepted>0)process.exit(19); // pending committed, RAM accepted, no ACK
 }
 return post(message,...args);
};
await import('../server/network-history-worker.js');
