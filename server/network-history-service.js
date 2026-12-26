import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { encodeNetworkPacket, decodeNetworkPacket } from './network-history-protocol.js';
// One active operation and one queued packet. No automatic replay after failure.
// Capture and explicit analytics reads share the same bounded worker queue.
export function createNetworkHistoryService({file,instance,enabled=false,geographyEnabled=false,mode,available=()=>false,
 now=Date.now,deadlineMs=2000,limits={},storage=null,workerUrl=new URL('./network-history-worker.js',import.meta.url)}={}){
 if(!Number.isInteger(deadlineMs)||deadlineMs<25||deadlineMs>5000)throw TypeError('Invalid worker deadline');
 const allowed=enabled===true&&geographyEnabled===true&&mode==='continuous';
 let worker=null,ready=false,stopping=false,closed=false,active=null,queue=[],nextId=0,token=null,closing=null,uncertainWrites=false;
 const counts={starts:0,completed:0,rejected:0,timeouts:0,failures:0};
 const mutation=op=>['write','pending','prune','close','ingest','tick','reserve'].includes(op);
 const answer=(error,job,started=false)=>({error,outcome:started?(mutation(job.op)?'unknown':'failed'):'not-started'});
 function finish(job,value){
  if(mutation(job.op)&&value.error)uncertainWrites=true;
  clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.abort);job.resolve(value);
 }
 function discardQueued(error){for(const job of queue)finish(job,answer(error,job));queue=[];}
 function stop(error){
  if(stopping)return;stopping=true;ready=false;counts.failures++;if(closing)closing.error=error;
  if(active){finish(active,answer(error,active,active.sent));active=null;}
  discardQueued('network-history-worker-unavailable');
  if(worker)void worker.terminate();else{stopping=false;if(closing){closing.resolve({closed:true,error});closing=null;}}
 }
 function launch(){
  const identity=randomUUID(),source=new Worker(workerUrl,{workerData:{file,instance,initialNow:now(),token:identity,limits,storage},
   resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8}});
  worker=source;token=identity;ready=false;counts.starts++;
  source.on('message',message=>{
   if(worker!==source||stopping)return;
   if(message?.v!==1||message.token!==identity){stop('network-history-worker-protocol');return;}
   if(Object.hasOwn(message,'ready')){
    if(ready){stop('network-history-worker-protocol');return;}
    if(message.ready!==true){stop(/^network-history-[a-z-]+$/.test(message.error)?message.error:'network-history-worker-unavailable');return;}
    ready=true;pump();return;
   }
   if(!active||!active.sent||message.id!==active.id){stop('network-history-worker-protocol');return;}
   let value;try{value=decodeNetworkPacket(message.payload);if(!value||Object.keys(value).length!==1||(!Object.hasOwn(value,'result')&&!/^network-history-[a-z-]+$/.test(value.error)))throw TypeError();}
   catch{stop('network-history-worker-protocol');return;}
   const job=active;active=null;counts.completed++;
   finish(job,value.error?answer(value.error,job,true):value);
   if(job.op==='close'){ready=false;if(value.error&&closing)closing.error=value.error;
    if(closing)closing.exitTimer=setTimeout(()=>stop('network-history-close-timeout'),deadlineMs);return;} 
   pump();
  });
  source.on('error',()=>{if(worker===source)stop('network-history-worker-unavailable');});
  source.on('exit',()=>{
   if(worker!==source)return;
   const expected=closing&&!active&&queue.length===0;
   if(!expected&&!stopping)counts.failures++;
   if(closing)clearTimeout(closing.exitTimer);
   worker=null;ready=false;token=null;stopping=false;
   if(active){finish(active,answer('network-history-worker-unavailable',active,active.sent));active=null;}
   discardQueued('network-history-worker-unavailable');
   if(closing){closing.resolve(expected&&!closing.error?{closed:true}:{closed:true,error:closing.error??'network-history-worker-unavailable'});closing=null;}
  });
 }
 function pressure(){try{return available()!==true;}catch{return true;}}
 function arm(job){
  job.abort=()=>{
   if(active===job){if(job.sent)Atomics.store(new Int32Array(job.cancellation),0,1);stop('network-history-cancelled');}
   else{queue=queue.filter(item=>item!==job);finish(job,answer('network-history-cancelled',job));}
  };
  job.signal?.addEventListener('abort',job.abort,{once:true});
  job.timer=setTimeout(()=>{
   counts.timeouts++;
   if(active===job)stop('network-history-worker-timeout');
   else{queue=queue.filter(item=>item!==job);finish(job,answer('network-history-worker-timeout',job));}
  },deadlineMs);
 }
 function dispatch(job){
  if(job.op!=='close'&&pressure()){active=null;counts.rejected++;finish(job,answer('network-history-storage-pressure',job));pump();return;}
  job.sent=true;job.cancellation=new SharedArrayBuffer(4);
  const payload=job.payload;job.payload=null;
  try{worker.postMessage({v:1,token,id:job.id,op:job.op,at:now(),payload,cancellation:job.cancellation},[payload]);}
  catch{stop('network-history-worker-unavailable');}
 }
 function pump(){
  if(stopping)return;
  if(!active&&queue.length)active=queue.shift();
  if(!active&&closing&&worker){
   active={id:++nextId,op:'close',payload:encodeNetworkPacket({clean:closing.clean&&!uncertainWrites}),resolve:()=>{},sent:false};
   arm(active);
  }
  if(!active)return;
  if(!worker){try{launch();}catch{stop('network-history-worker-unavailable');return;}}
  if(ready&&!active.sent)dispatch(active);
 }
 function request(op,input,{signal}={}){
  if(closed||!allowed)return Promise.resolve({error:'network-history-disabled',outcome:'not-started'});
  if(stopping)return Promise.resolve({error:'network-history-worker-stopping',outcome:'not-started'});
  if(signal?.aborted)return Promise.resolve({error:'network-history-cancelled',outcome:'not-started'});
  if(pressure())return Promise.resolve({error:'network-history-storage-pressure',outcome:'not-started'});
  if(active&&queue.length>=1){counts.rejected++;return Promise.resolve({error:'network-history-worker-busy',outcome:'not-started'});}
  let payload;try{payload=encodeNetworkPacket(input);}catch{counts.rejected++;return Promise.resolve({error:'network-history-packet-budget',outcome:'not-started'});}
  return new Promise(resolve=>{
   const job={id:++nextId,op,payload,resolve,signal,sent:false};
   arm(job);if(active)queue.push(job);else active=job;pump();
  });
 }
 return {
  start:options=>request('init',{},options),
  reserveTickets:options=>request('reserve',{},options),
  writeHour:(hour,entries,options={})=>request('write',{hour,entries,options:{incomplete:options.incomplete??false,skipped:options.skipped??0}},{signal:options.signal}),
  ingest:(events,loss=null,options)=>request('ingest',{events,loss},options),
  tick:(options={})=>request('tick',{force:options.force===true},{signal:options.signal}),
  markPending:(hour,options)=>request('pending',{hour},options),
  read:(filters,options)=>request('read',{filters},options),
  rank:(filters,groups=[],options)=>request('rank',{filters,groups},options),
  heatmap:(filters,options)=>request('heatmap',{filters},options),
  countries:(filters,options)=>request('countries',{filters},options),
  loadHour:(hour,options)=>request('load',{hour},options),
  prune:(options={})=>request('prune',{maxReferences:options.maxReferences??64,maxPatterns:options.maxPatterns??64},{signal:options.signal}),
  stats:()=>({...counts,workerAlive:Boolean(worker),uncertainWrites,inFlight:Number(Boolean(active)),queued:queue.length,queuedBytes:queue.reduce((sum,job)=>sum+(job.payload?.byteLength??0),0),
   state:closed?'closed':stopping?'stopping':worker?(ready?'ready':'starting'):'idle'}),
  close({clean=false}={}){
   if(closing)return closing.promise;
   if(closed&&!worker)return Promise.resolve({closed:true});
   closed=true;discardQueued('network-history-closed');
   if(!worker)return Promise.resolve({closed:true});
   let resolve;const promise=new Promise(done=>{resolve=done;});closing={clean:clean===true,resolve,promise};pump();return promise;
  }
 };
}
