import {normalizeSegmentHistoryRequest} from './segment-history-ranking.js';
import {normalizeProviderGroups} from '../public/network-intelligence.js';
const ROUTE='/api/v1/network/segment-history';
// Normal bounded pre-flush collection is not an enrichment backlog. No collector waits or flushes.
export function segmentHistoryReadAllowed({healthy,pendingEvents,bufferedEvents,bufferedBytes,maxBufferedEvents,maxBufferedBytes,enrichmentInFlight=false,flushError=null,stopping=false}={}){
 if(healthy!==true||enrichmentInFlight||flushError||stopping||pendingEvents!==0)return false;
 if(![bufferedEvents,bufferedBytes,maxBufferedEvents,maxBufferedBytes].every(v=>Number.isSafeInteger(v)&&v>=0)||maxBufferedEvents<1||maxBufferedBytes<1)return false;
 return bufferedEvents<=Math.min(250,Math.floor(maxBufferedEvents/4))&&bufferedBytes<=Math.min(262144,Math.floor(maxBufferedBytes/4));
}
// Mounted after the existing session middleware. Explicit read-only POST, no background polling.
export function registerSegmentHistoryRoutes(app,{capture=null,now=Date.now,canRead=()=>false,json}={}){
 let lastRead=null;
 app.get(ROUTE,(_req,res)=>res.set('Cache-Control','no-store').status(capture?405:404).json({error:capture?'segment-history-use-post':'segment-history-disabled'}));
 const parse=(req,res,next)=>json(req,res,error=>error?res.set('Cache-Control','no-store').status(error.type==='entity.too.large'?413:400).json({error:'segment-history-invalid-body'}):next());
 app.post(ROUTE,parse,async(req,res)=>{
  res.set('Cache-Control','no-store');if(!capture)return res.status(404).json({error:'segment-history-disabled'});
  try{if(req.headers['sec-fetch-site']==='cross-site'||req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw Error();}catch{return res.status(403).json({error:'forbidden'});}
  let request,groups;
  try{
   const body=req.body;if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['window','filters','groups'].includes(k)))throw Error();
   request=normalizeSegmentHistoryRequest({window:body.window,filters:body.filters});if(Buffer.byteLength(JSON.stringify(body.groups??[]))>16384)throw Error();groups=normalizeProviderGroups(body.groups??[]);
  }catch{return res.status(400).json({error:'segment-history-invalid-request'});}
  if(lastRead!==null&&now()-lastRead<60000){res.set('Retry-After',String(Math.max(1,Math.ceil((60000-now()+lastRead)/1000))));return res.status(429).json({error:'segment-history-rate-limit'});}
  try{const stats=capture.service.stats();if(!canRead()||capture.running||capture.queue?.length||capture.lossRange||stats.inFlight||stats.queued)throw Error();}catch{return res.status(503).json({error:'segment-history-deferred'});}
  lastRead=now();const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};res.on('close',abort);
  try{
   const response=await capture.service.dashboard(request,groups,{signal:controller.signal});if(res.destroyed||controller.signal.aborted)return;
   if(response.error)return res.status(response.error.includes('budget')?422:503).json({error:response.error});return res.json(response.result);
  }catch{if(!res.destroyed)return res.status(503).json({error:'segment-history-unavailable'});}finally{res.removeListener('close',abort);}
 });
}
