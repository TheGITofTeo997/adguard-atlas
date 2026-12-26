import { createNetworkHistoryService } from './network-history-service.js';
// Reuse the reviewed bounded transport, not network capture/storage/ranking.
export function createSegmentHistoryService({file,instance,enabled=false,segmentsEnabled=false,geographyEnabled=false,mode,available=()=>false,now=Date.now,deadlineMs=2000,storage=null,workerUrl=new URL('./segment-history-worker.js',import.meta.url)}={}){
 const bridge=createNetworkHistoryService({file,instance,enabled:enabled===true&&segmentsEnabled===true,geographyEnabled,mode,available,now,deadlineMs,storage,workerUrl});
 const translate=async promise=>{const value=await promise;return value.error?{...value,error:value.error.replace('network-history-','segment-history-')}:value;};
 return {start:options=>translate(bridge.start(options)),reserveTickets:options=>translate(bridge.reserveTickets(options)),ingest:(events,loss=null,options)=>translate(bridge.ingest(events,loss,options)),tick:options=>translate(bridge.tick(options)),
  readHours:(fromHour,toHour,options)=>translate(bridge.read({fromHour,toHour},options)),loadHour:(hour,options)=>translate(bridge.loadHour(hour,options)),stats:bridge.stats,
  dashboard:(request,groups=[],options)=>translate(bridge.rank(request,groups,options)),
  close:options=>translate(bridge.close(options))};
}
