import { normalizeGeographyFilters } from '../public/geography-filters.js';
import { normalizeProviderGroups } from '../public/network-intelligence.js';
const ROUTE='/api/v1/geography/networks';
const HOUR=3600000;
// Registered below auth.require. Read-only POST carries bounded browser-local groups.
export function registerNetworkHistoryRoutes(app,{capture=null,instance,now=Date.now,canRead=()=>false,json}={}){
 let lastRead=null;
 app.get(ROUTE,(_req,res)=>res.set('Cache-Control','no-store').status(capture?405:404).json({error:capture?'network-history-use-post':'network-history-disabled'}));
 const parse=(req,res,next)=>json(req,res,error=>{
  if(!error)return next();
  res.set('Cache-Control','no-store').status(error.type==='entity.too.large'?413:400).json({error:'network-history-invalid-body'});
 });
 app.post(ROUTE,parse,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!capture)return res.status(404).json({error:'network-history-disabled'});
  if(req.headers.origin){
   try{if(new URL(req.headers.origin).host!==req.headers.host)throw Error();}
   catch{return res.status(403).json({error:'forbidden'});}
  }
  let filters,groups,window,view;
  try{
   const body=req.body;
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['window','filters','groups','view'].includes(k)))throw TypeError();
   view=body.view??'ranking';if(!['ranking','heatmap','countries'].includes(view))throw TypeError();
   window=body.window??'24h';if(!['24h','7d'].includes(window))throw TypeError();
   const input=body.filters??{};
   if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['country','asn','provider','status','recordType','excludeLocal'].includes(k)))throw TypeError();
   const toMs=Math.floor(now()/HOUR)*HOUR;
   filters=normalizeGeographyFilters({...input,instance,fromMs:toMs-(window==='7d'?168:24)*HOUR,toMs});
   if(Buffer.byteLength(JSON.stringify(body.groups??[]))>16384)throw TypeError();
   groups=normalizeProviderGroups(body.groups??[]);
   if(view!=='ranking'&&groups.length)throw TypeError();
  }catch{return res.status(400).json({error:'network-history-invalid-request'});}
  if(lastRead!==null&&now()-lastRead<60000){
   res.set('Retry-After',String(Math.max(1,Math.ceil((60000-(now()-lastRead))/1000))));
   return res.status(429).json({error:'network-history-rate-limit'});
  }
  try{
   const stats=capture.service.stats();
   if(!canRead()||stats.inFlight||stats.queued)return res.status(503).json({error:'network-history-deferred'});
  }catch{return res.status(503).json({error:'network-history-deferred'});}
  lastRead=now();
  const cancellation=new AbortController(),abort=()=>{if(!res.writableEnded)cancellation.abort();};
  res.on('close',abort);
  try{
   const response=await (view==='countries'?capture.service.countries(filters,{signal:cancellation.signal}):view==='heatmap'?capture.service.heatmap(filters,{signal:cancellation.signal}):capture.service.rank(filters,groups,{signal:cancellation.signal}));
   if(res.destroyed||cancellation.signal.aborted)return;
   if(response.error)return res.status(response.error.includes('budget')?422:503).json({error:response.error});
   return res.json({...response.result,window,filters});
  }catch{if(!res.destroyed)return res.status(503).json({error:'network-history-unavailable'});}
  finally{res.removeListener('close',abort);}
 });
}
