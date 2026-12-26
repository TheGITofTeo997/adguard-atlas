import {createNetworkHistoryService} from './network-history-service.js';
// Transport only: client activity does not require geography or segment configuration.
export function createClientHistoryService({file,instance,enabled=false,mode,available=()=>false,now=Date.now,deadlineMs=2000,storage=null,workerUrl=new URL('./client-history-worker.js',import.meta.url)}={}){
 const bridge=createNetworkHistoryService({file,instance,enabled,geographyEnabled:true,mode,available,now,deadlineMs,storage,workerUrl});
 const translate=async promise=>{const value=await promise;return value.error?{...value,error:value.error.replace('network-history-','client-history-')}:value;};
 return {start:options=>translate(bridge.start(options)),reserveTickets:options=>translate(bridge.reserveTickets(options)),ingest:(events,loss=null,options)=>translate(bridge.ingest(events,loss,options)),tick:options=>translate(bridge.tick(options)),
  profile:(request,groups=[],options)=>translate(bridge.rank(request,groups,options)),directory:(request={},options)=>translate(bridge.read({view:'directory',request},options)),
  readClientHours:(client,fromHour,toHour,options)=>translate(bridge.read({client,fromHour,toHour},options)),readHours:(fromHour,toHour,options)=>translate(bridge.read({fromHour,toHour},options)),loadHour:(hour,options)=>translate(bridge.loadHour(hour,options)),stats:bridge.stats,close:options=>translate(bridge.close(options))};
}
