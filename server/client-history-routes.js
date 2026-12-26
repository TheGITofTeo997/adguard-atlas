import {normalizeClientProfileRequest} from './client-history-profile.js';
import {normalizeClientDirectoryRequest} from './client-identity.js';
import {normalizeProviderGroups} from '../public/network-intelligence.js';
import {decorateClientHistory} from './client-metadata-routes.js';
import {decorateClientSources} from './client-source-routes.js';
export const CLIENT_HISTORY_ROUTE='/api/v1/network/clients';
// Mount below session authentication. Reads never flush, await or scan the collector.
export function registerClientHistoryRoutes(app,{capture=null,metadata=null,sources=null,now=Date.now,canRead=()=>false,json}={}){
 const last={directory:null,profile:null};
 app.get(CLIENT_HISTORY_ROUTE,(_req,res)=>res.set('Cache-Control','no-store').status(capture?405:404).json({error:capture?'client-history-use-post':'client-history-disabled'}));
 const parse=(req,res,next)=>json(req,res,error=>error?res.set('Cache-Control','no-store').status(error.type==='entity.too.large'?413:400).json({error:'client-history-invalid-body'}):next());
 app.post(CLIENT_HISTORY_ROUTE,parse,async(req,res)=>{
  res.set('Cache-Control','no-store');if(!capture)return res.status(404).json({error:'client-history-disabled'});
  try{if(req.headers['sec-fetch-site']==='cross-site'||req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw Error();}catch{return res.status(403).json({error:'forbidden'});}
  let view,request,groups=[];
  try{const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b))throw Error();view=b.view;
   if(view==='directory'){if(Object.keys(b).some(k=>!['view','limit','after'].includes(k)))throw Error();request=normalizeClientDirectoryRequest({limit:b.limit,after:b.after},capture.instance);}
   else if(view==='profile'){if(Object.keys(b).some(k=>!['view','client','window','filters','includeOpen','groups'].includes(k)))throw Error();request=normalizeClientProfileRequest({client:b.client,window:b.window,filters:b.filters,includeOpen:b.includeOpen},capture.instance);if(Buffer.byteLength(JSON.stringify(b.groups??[]))>16384)throw Error();groups=normalizeProviderGroups(b.groups??[]);}
   else throw Error();
  }catch(error){return res.status(error.code==='client-history-outside-retention'?422:400).json({error:error.code==='client-history-outside-retention'?error.code:'client-history-invalid-request'});}
  const interval=view==='directory'?5000:60000,at=now();
  if(last[view]!==null&&at-last[view]<interval){res.set('Retry-After',String(Math.max(1,Math.ceil((interval-at+last[view])/1000))));return res.status(429).json({error:'client-history-rate-limit'});}
  try{const stats=capture.service.stats();if(!canRead()||capture.running||capture.queue?.length||capture.lossRange||stats.inFlight||stats.queued)throw Error();}catch{return res.status(503).json({error:'client-history-deferred'});}
  last[view]=at;const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};res.on('close',abort);
  try{const response=await(view==='directory'?capture.service.directory(request,{signal:controller.signal}):capture.service.profile(request,groups,{signal:controller.signal}));if(res.destroyed||controller.signal.aborted)return;
   if(response.error){const error=/^client-history-[a-z-]+$/.test(response.error)?response.error:'client-history-unavailable';return res.status(error.includes('budget')?422:503).json({error});}return res.json(decorateClientSources(decorateClientHistory(response.result,view,metadata),view,sources));
  }catch{if(!res.destroyed)return res.status(503).json({error:'client-history-unavailable'});}finally{res.removeListener('close',abort);}
 });
}
