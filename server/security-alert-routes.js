import {normalizeAlertListRequest,normalizeAlertAuditRequest,normalizeAlertAction,isAlertKey} from './security-alert-data.js';
import {normalizeGapRecoveryRequest} from './security-core-recovery.js';
export const SECURITY_ALERT_ROUTE='/api/v1/security/alerts';
// Mount below session authentication. No collection, training, flush or scheduler commands exposed.
export function registerSecurityAlertRoutes(app,{enabled=false,service=null,recovery=null,instance,now=Date.now,canRead=()=>false,canWrite=()=>false,status=()=>({state:'awaiting-source'}),json}={}){
 const route=SECURITY_ALERT_ROUTE,last={list:null,read:null,audit:null,action:null,recovery:null,recover:null},interval={list:1000,read:1000,audit:3000,action:500,recovery:1000,recover:3000};
 const detection=async(signal)=>{try{const value=await status({signal}),state=value?.state;return ['inactive','awaiting-source','learning','observed','gapped','degraded'].includes(state)?{state,evidence:value.evidence??null}:{state:'unknown',evidence:null};}catch{return {state:'unknown',evidence:null};}};
 const available=(_req,res,next)=>{res.set('Cache-Control','no-store');if(enabled!==true)return res.status(404).json({error:'security-alert-disabled',state:'inactive'});if(!service)return res.status(503).json({error:'security-alert-unavailable',state:'unavailable'});next();};
 app.get(route,async(_req,res)=>{res.set('Cache-Control','no-store');const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};res.on('close',abort);try{const d=enabled!==true?{state:'inactive',evidence:null}:!service?{state:'unavailable',evidence:null}:await detection(controller.signal);if(res.destroyed)return;return res.status(enabled===true&&!service?503:200).json({enabled:enabled===true,...d,detectors:['volume'],notifications:false});}finally{res.removeListener('close',abort);}});
 const parse=(req,res,next)=>{
  try{if(req.headers['sec-fetch-site']==='cross-site')throw Error();if(req.headers.origin){const origin=new URL(req.headers.origin);if(!['http:','https:'].includes(origin.protocol)||origin.origin!==req.headers.origin||origin.host!==req.headers.host)throw Error();}}catch{return res.status(403).json({error:'forbidden'});}
  if(!req.is('application/json'))return res.status(415).json({error:'json-required'});
  json(req,res,error=>error?res.status(error.type==='entity.too.large'?413:400).json({error:'security-alert-invalid-body'}):next());
 };
 app.post(route,available,parse,async(req,res)=>{
  let view,request;try{const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b))throw Error();({view,...request}=b);
   if(view==='list'){normalizeAlertListRequest(request,instance);}
   else if(view==='audit'){normalizeAlertAuditRequest(request);}
   else if(view==='read'){if(Object.keys(request).join(',')!=='key'||!isAlertKey(request.key))throw Error();}
   else if(view==='action'){request=normalizeAlertAction(request);}
   else if(view==='recovery'&&recovery){if(Object.keys(request).length)throw Error();}
   else if(view==='recover'&&recovery){request=normalizeGapRecoveryRequest(request);}
   else throw Error();
  }catch{return res.status(400).json({error:'security-alert-invalid-request'});}
  const mutation=view==='action'||view==='recover';
  try{const stats=service.stats();if(!(mutation?canWrite():canRead())||stats.inFlight||stats.queued)throw Error();}catch{return res.status(503).json({error:'security-alert-deferred',state:'degraded'});}
  const at=now();if(last[view]!==null&&at-last[view]<interval[view]){res.set('Retry-After',String(Math.max(1,Math.ceil((interval[view]-at+last[view])/1000))));return res.status(429).json({error:'security-alert-rate-limit'});}last[view]=at;
  const controller=new AbortController(),abort=()=>{if(!res.writableEnded)controller.abort();};res.on('close',abort);
  try{const options={signal:controller.signal},response=await(view==='recovery'?recovery.readRecovery(options):view==='recover'?recovery.recoverGap(request.fromMs,request.revision,options):view==='list'?service.listAlerts(request,options):view==='audit'?service.alertAudit(request,options):view==='read'?service.getAlert(request.key,options):service.transitionAlert(request.key,request.action,{revision:request.revision,untilMs:request.untilMs},options));
   if(res.destroyed||controller.signal.aborted)return;
   if(response.error){const error=/^security-core-[a-z-]+$/.test(response.error)?response.error:'security-alert-unavailable',reloadRequired=mutation&&(response.outcome==='unknown'||error.endsWith('recovery-conflict'));
    const code=error.endsWith('revision-conflict')||error.endsWith('recovery-conflict')||error.endsWith('cursor-expired')?409:error.endsWith('not-found')?404:/invalid-(request|transition|mute|time)$/.test(error)?422:503;
    return res.status(code).json({error,reloadRequired});
   }
   if(view==='read'&&response.result===null)return res.status(404).json({error:'security-alert-not-found'});
   const d=await detection(controller.signal);if(res.destroyed)return;return res.json({result:response.result,detectionState:d.state});
  }catch{return !res.destroyed&&res.status(503).json({error:'security-alert-unavailable',reloadRequired:mutation});}finally{res.removeListener('close',abort);}
 });
}
