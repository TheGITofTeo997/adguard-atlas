import {normalizeSecurityVolumeScope} from './security-volume.js';
import {SECURITY_RECORD_TYPES as types} from './security-aggregation.js';

export const BEHAVIOR_PATH='/api/v1/security/behavior';
const reject=()=>{throw Error('invalid-profile-request');};
const keys=v=>v&&typeof v==='object'&&!Array.isArray(v)?Object.keys(v).sort().join(','):'';
const revision=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);

function parse(instance,body){
 const action=body?.action;
 if(action==='inspect'){
  if(keys(body)!=='action,scope')reject();
 }else if(!['enroll','reset','remove'].includes(action)||keys(body)!=='action,confirmation,revision,scope'
     ||body.confirmation!=='profile-'+action||(action==='enroll'?body.revision!==null:!revision(body.revision)))reject();
 const scope=normalizeSecurityVolumeScope(instance,body.scope);
 return {action,scope};
}

// Expose current calendar evidence only. No raw baseline, rule key, instance or client ID.
export function describeBehavior(value,from){
 const profile=value.profile;
 const result={version:1,registered:value.registered,revision:value.revision,sinceMs:value.sinceMs,
  lastMs:value.lastMs,slot:value.slot,degraded:value.degraded,completeTraffic:false,
  state:value.registered?'learning':'unselected',evidence:null};
 if(!profile)return result;
 const {volume,expected,last}=profile,rule=JSON.parse(volume.ruleKey);
 const days=volume.days.filter(d=>d>=Math.floor(from/86400000)-27).length;
 const mature=from-volume.firstMs>=rule.warmupDays*86400000&&volume.samples>=rule.minSamples
  &&days>=rule.minDays&&from-volume.lastMs<=rule.maxAgeDays*86400000;
 result.state=mature?'observed':'learning';
 result.evidence={
  fromMs:volume.lastMs-rule.bucketMinutes*60000,toMs:volume.lastMs,
  samples:volume.samples,distinctDays:days,warmupDays:rule.warmupDays,minSamples:rule.minSamples,minDays:rule.minDays,
  queries:volume.lastQueries,meanQueries:mature?volume.mean:null,
  recordTypes:types.map((type,i)=>({type,share:last[i],meanShare:mature?expected[i]:null})).filter(row=>row.share||row.meanShare),
  domains:{method:'sha256-hll-256',estimatedCount:Math.round(last.at(-1)*volume.lastQueries),
   meanShareEstimate:mature?expected.at(-1):null}
 };
 return result;
}

// Mounted under the session middleware. No implicit enrollment on read.
export function registerBehaviorRoutes(app,{runtime=null,instance,json,now=Date.now}={}){
 let nextRead=0,nextWrite=0;
 app.post(BEHAVIOR_PATH,(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(!runtime?.behaviorEnabled)return res.status(404).json({error:'profile-disabled'});
  try{
   if(req.headers['sec-fetch-site']==='cross-site')reject();
   if(req.headers.origin){
    const origin=new URL(req.headers.origin);
    if(!['http:','https:'].includes(origin.protocol)||origin.origin!==req.headers.origin||origin.host!==req.headers.host)reject();
   }
  }catch{return res.status(403).json({error:'forbidden'});}
  if(!req.is('application/json'))return res.status(415).json({error:'json-required'});
  json(req,res,error=>error?res.status(error.type==='entity.too.large'?413:400).json({error:'invalid-profile-input'}):next());
 },async(req,res)=>{
  let query;
  try{query=parse(instance,req.body);}catch{return res.status(400).json({error:'invalid-profile-request'});}
  const {action,scope}=query,read=action==='inspect',at=now();
  if(!runtime.canRead())return res.status(503).json({error:'profile-deferred'});
  if(at<(read?nextRead:nextWrite)){
   res.set('Retry-After',read?'1':'3');
   return res.status(429).json({error:'profile-busy'});
  }
  if(read)nextRead=at+1000;
  else nextWrite=at+3000;
  const abort=new AbortController(),cancel=()=>{if(!res.writableEnded)abort.abort();};
  res.on('close',cancel);
  try{
   const capture=runtime.capture,options={signal:abort.signal};
   const from=Math.floor(at/capture.width)*capture.width;
   const reply=await(read?capture.service.inspectProfile(scope,from,options):
    capture.service.configureProfile(scope,action,req.body.revision,options));
   if(res.destroyed||abort.signal.aborted)return;
   if(reply.error){
    const conflict=['security-core-profile-conflict','security-core-profile-capacity'].includes(reply.error);
    return res.status(conflict?409:503).json({error:conflict?reply.error:'profile-unavailable',reloadRequired:!read});
   }
   const result=reply.result;
   if(typeof result?.registered!=='boolean'||(result.registered?!revision(result.revision):result.revision!==null))reject();
   return res.json(read?describeBehavior(result,from):{version:1,registered:result.registered,revision:result.revision});
  }catch{
   if(!res.destroyed)return res.status(503).json({error:'profile-unavailable',reloadRequired:!read});
  }finally{res.removeListener('close',cancel);}
 });
}
