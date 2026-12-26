import {FirstSeenSealCatalog} from './security-first-seen-sealer.js';
import {FirstSeenAdmissionQuality} from './security-first-seen-quality.js';
import {normalizeFirstSeenQuestion} from './security-public-suffix.js';
import {SecurityFirstSeenBuffer} from './security-first-seen-buffer.js';
import {createSecurityFirstSeenService} from './security-first-seen-service.js';
import {normalizeClientInstance,observedClientIdentity} from './client-identity.js';
import {normalizeSegmentAssignment} from '../public/network-segment-live.js';
import {regionForTerritory} from './territory-regions.js';
import {isPublicAddress} from './ip-address.js';

export const FIRST_SEEN_CAPTURE_LIMITS=Object.freeze({pending:2000,seen:4096,seenBytes:1048576,admissions:2000,records:256,answers:64,countries:32,queued:128,queueBytes:524288,chunk:16,horizonMs:120000,expireRows:64,coverageGaps:256});
const L=FIRST_SEEN_CAPTURE_LIMITS,time=n=>Number.isSafeInteger(n)&&n>=0&&n<8.64e15;
export function createSecurityFirstSeenCapture(options={}){return options.enabled===true&&options.mode==='continuous'?new SecurityFirstSeenCapture(options):null;}
// RAM-only postcommit adapter. No raw read, timers, resolver, PSL lookup or replay.
// The runtime attaches only under the explicit scoped First Seen opt-in.
export class SecurityFirstSeenCapture{
 #consideredAdmissions=0;#sourceLoss=null;
 #seen=new Map();#seenBytes=0;#queue=[];#queueBytes=0;#scheduled=false;#stopping=false;#closing=null;
 #counts={admitted:0,duplicates:0,ignored:0,recorded:0,bufferedQueries:0,dropped:0,partialQueries:0,unavailableScopes:0,unknownCountryQueries:0,excludedCountryQueries:0,noDestinationQueries:0};
 constructor({instance,now=Date.now,maxPending=L.pending,kinds=['fqdn'],scopes=['instance'],includePrivate=true,pslSha256=null,buffer,service,...options}){
  normalizeClientInstance(instance);if(!time(now())||!Number.isInteger(maxPending)||maxPending<1||!Array.isArray(kinds)||!kinds.length||kinds.length>3||new Set(kinds).size!==kinds.length||kinds.some(k=>!['fqdn','registrable-domain','country'].includes(k))||!Array.isArray(scopes)||!scopes.length||scopes.length>3||new Set(scopes).size!==scopes.length||scopes.some(k=>!['instance','client','segment'].includes(k))||typeof includePrivate!=='boolean'||(kinds.includes('registrable-domain')?!/^[a-f0-9]{64}$/.test(pslSha256??''):pslSha256!==null))throw TypeError('Invalid First Seen capture');
  Object.assign(this,{instance,now,maxPending:Math.min(maxPending,L.pending),started:now(),kinds:Object.freeze([...kinds]),scopes:Object.freeze([...scopes]),includePrivate,pslSha256});this.pending=new Map();
  this.quality=new FirstSeenAdmissionQuality({instance,now});this.catalog=new FirstSeenSealCatalog({instance,now});
  if(scopes.includes('instance'))for(const kind of kinds){const reg=kind==='registrable-domain';this.catalog.register({version:1,instance,scope:{kind:'instance',id:instance},kind,includePrivate:reg?includePrivate:false,pslSha256:reg?pslSha256:null,ruleVersion:1},now(),{fixed:true});}
  this.service=service??(buffer?null:createSecurityFirstSeenService({...options,instance,now,enabled:true,mode:'continuous',pslEnabled:kinds.includes('registrable-domain')}));
  this.buffer=buffer??new SecurityFirstSeenBuffer({instance,service:this.service,now,available:options.available,observer:{state:value=>this.quality.state(value),committed:value=>this.quality.committed(value),loss:range=>this.quality.loss(range.from,range.to)}});
  if(!['offer','markLoss','tick','flush','reconcile','stats','close'].every(k=>typeof this.buffer[k]==='function'))throw TypeError('Invalid First Seen buffer');
 }
 #identity(row){if(!Number.isSafeInteger(row?.id)||row.id<1||!time(row.timestamp)||typeof row.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(row.fingerprint)||!Number.isSafeInteger(row.occurrence)||row.occurrence<1)throw Error('identity');return JSON.stringify([row.id,row.timestamp,row.fingerprint,row.occurrence]);}
 #loss(timestamp,count=1){this.#counts.dropped+=count;const at=this.now();const from=time(timestamp)?Math.min(timestamp,at+2000):at;this.quality.loss(from,from+1);this.buffer.markLoss(from);}
 #expire(){const at=this.now();let count=0;for(const [key,item]of this.#seen){if(count++>=L.expireRows||at-Math.max(item.admittedAt,item.timestamp)<=L.horizonMs)break;this.#seen.delete(key);this.#seenBytes-=item.size;const old=this.pending.get(item.id);if(old?.key===key){this.pending.delete(item.id);this.#loss(old.timestamp);}}}
 admit(entries){if(this.#stopping)return;this.#expire();const at=this.now();if(!Array.isArray(entries)||entries.length>L.admissions){this.#loss(at);return;}
  this.#consider(entries.length);
  for(const entry of entries){if(entry?.mode!=='live'){this.#counts.ignored++;continue;}let key;try{key=this.#identity(entry);}catch{this.#loss(at);continue;}
   if(entry.timestamp<this.started||entry.timestamp<at-L.horizonMs||entry.timestamp>at+2000){this.#counts.ignored++;this.#loss(Math.min(entry.timestamp,at));continue;}
   if(this.#seen.has(key)){this.#counts.duplicates++;continue;}const old=this.pending.get(entry.id);if(old){this.pending.delete(entry.id);this.#loss(old.timestamp);}
   const size=2*Buffer.byteLength(key)+64;if(this.pending.size>=this.maxPending||this.#seen.size>=L.seen||this.#seenBytes+size>L.seenBytes){this.#loss(entry.timestamp);continue;}
   const item={key,id:entry.id,timestamp:entry.timestamp,admittedAt:at,size};this.pending.set(entry.id,item);this.#seen.set(key,item);this.#seenBytes+=size;this.#counts.admitted++;this.quality.admit(entry.timestamp);
  }
 }
 #scope(event){const scopes=[],missingScopes=[];let client=null;try{client=observedClientIdentity(this.instance,event.query.client).address;}catch{}
  let assignment=null;if(event.segmentAssignment!==undefined&&event.segmentAssignment!==null)assignment=normalizeSegmentAssignment(event.segmentAssignment);
  for(const kind of this.scopes){if(kind==='instance')scopes.push({kind,id:this.instance});else if(kind==='client'&&client)scopes.push({kind,id:client});else if(kind==='segment'&&client&&assignment)scopes.push({kind,id:assignment.segmentId??'unassigned',revision:assignment.revision});else{this.#counts.unavailableScopes++;missingScopes.push(kind);}}
  return {scopes,missingScopes};
 }
 #observations(event){const q=event.query;if(!q||typeof q.domain!=='string'||!q.domain||q.domain.length>1024||Buffer.byteLength(q.domain)>1024||typeof event.inferred!=='boolean'||!(event.observed instanceof Set)||event.observed.size>L.answers||!Array.isArray(event.answers)||event.answers.length>L.answers)throw Error('event');
  const {scopes,missingScopes}=this.#scope(event),countries=new Set();let unknown=false;
  if(this.kinds.includes('country')){
   if(event.filteringKnown===true&&q.filtered===true)this.#counts.excludedCountryQueries++;
   else if(!event.inferred&&event.observed.size===0&&event.answers.length===0)this.#counts.noDestinationQueries++;
   else if(event.inferred||event.filteringKnown!==true||q.filtered!==false){this.#counts.excludedCountryQueries++;unknown=true;}
   else{for(const answer of event.answers){const ip=answer?.ip,d=answer?.destination,code=typeof d?.countryCode==='string'?d.countryCode.toUpperCase():null;
     if(typeof ip==='string'&&event.observed.has(ip)&&isPublicAddress(ip)&&typeof d?.geoSource==='string'&&d.geoSource.trim()&&d.geoSource.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(d.geoSource)&&code&&regionForTerritory(code))countries.add(code);else unknown=true;
    }if(!countries.size||[...event.observed].some(ip=>!event.answers.some(answer=>answer.ip===ip)))unknown=true;
   }if(unknown)this.#counts.unknownCountryQueries++;
  }
  if(countries.size>L.countries)throw Error('country-budget');const observations=[],channels=[],question=normalizeFirstSeenQuestion(q.domain),excludedQuestion=['dns-root','reverse-dns-tree'].includes(question.reason);if(!question.fqdn&&!excludedQuestion)throw Error('invalid-question');
  for(const scope of scopes)for(const kind of this.kinds){const registrable=kind==='registrable-domain',namespace={version:1,instance:this.instance,scope,kind,includePrivate:registrable?this.includePrivate:false,pslSha256:registrable?this.pslSha256:null,ruleVersion:1};
   const values=kind==='country'?[...countries]:excludedQuestion?[]:[q.domain];channels.push({namespace,expected:values.length,partial:kind==='country'&&unknown,excluded:!values.length&&!(kind==='country'&&unknown)});
   for(const value of values)observations.push({namespace,value,atMs:event.timestamp,origin:kind==='country'?'observed-geoip':'observed-query'});
  }
  return {observations,channels,missingScopes,partial:scopes.length!==this.scopes.length||unknown};
 }
 #copy(event){const q=event.query;if(!q||typeof q.domain!=='string'||!q.domain||Buffer.byteLength(q.domain)>1024||q.client!==undefined&&q.client!==null&&(typeof q.client!=='string'||q.client.length>253)||typeof event.inferred!=='boolean'||!(event.observed instanceof Set)||event.observed.size>L.answers||!Array.isArray(event.answers)||event.answers.length>L.answers)throw Error('event');
  const observed=[...event.observed];if(observed.some(ip=>typeof ip!=='string'||ip.length>64))throw Error('address-budget');
  const copy={timestamp:event.timestamp,query:{domain:q.domain,client:q.client,filtered:typeof q.filtered==='boolean'?q.filtered:null},filteringKnown:event.filteringKnown===true,inferred:event.inferred,segmentAssignment:event.segmentAssignment==null?null:normalizeSegmentAssignment(event.segmentAssignment),observed,answers:event.answers.map(answer=>{if(typeof answer?.ip!=='string'||answer.ip.length>64)throw Error('address-budget');const d=answer.destination;return {ip:answer.ip,destination:{countryCode:typeof d?.countryCode==='string'&&d.countryCode.length<=16?d.countryCode:null,geoSource:typeof d?.geoSource==='string'&&d.geoSource.length<=128?d.geoSource:null}};})};
  const size=2*Buffer.byteLength(JSON.stringify(copy))+512;copy.observed=new Set(observed);return {event:copy,size};
 }
 #process(event){try{if(event.timestamp<this.now()-L.horizonMs||event.timestamp>this.now()+2000)throw Error('expired');const {observations,channels,missingScopes,partial}=this.#observations(event);if(partial)this.#counts.partialQueries++;
  if(observations.length){if(!this.buffer.offer(observations).accepted){this.#loss(event.timestamp);return;}this.#counts.bufferedQueries++;}
  if(!this.quality.resolve(event.timestamp,channels,observations,missingScopes))this.#loss(event.timestamp,0);else for(const channel of channels)this.catalog.register(channel.namespace,event.timestamp);
 }catch{this.#loss(event.timestamp);}}
 #schedule(){if(this.#scheduled||!this.#queue.length)return;this.#scheduled=true;setImmediate(()=>{this.#scheduled=false;const started=performance.now();for(let n=0;n<L.chunk&&this.#queue.length;n++){const item=this.#queue.shift();this.#queueBytes-=item.size;this.#process(item.event);if(performance.now()-started>=5)break;}this.#schedule();});}
 async idle(){for(let n=0;n<L.queued&&this.#scheduled;n++)await new Promise(r=>setImmediate(r));return !this.#queue.length;}
 record(events){if(this.#stopping)return;if(!Array.isArray(events)||events.length>L.records){this.#loss(this.now());return;}
  for(const event of events){const item=this.pending.get(event?.id);if(!item){this.#counts.ignored++;continue;}
   let key;try{key=this.#identity(event);}catch{this.pending.delete(event.id);this.#loss(item.timestamp);continue;}
   if(key!==item.key){this.#counts.ignored++;this.#loss(item.timestamp,0);continue;}this.pending.delete(event.id);this.#counts.recorded++;
   try{const copy=this.#copy(event);if(this.#queue.length>=L.queued||this.#queueBytes+copy.size>L.queueBytes)throw Error('queue-budget');this.#queue.push(copy);this.#queueBytes+=copy.size;}catch{this.#loss(item.timestamp);}
  }this.#schedule();
 }
 #consider(count){const sum=this.#consideredAdmissions+count;this.#consideredAdmissions=this.#consideredAdmissions<0||!Number.isSafeInteger(sum)||sum>200000?-1:sum;}
 #collectorLoss(from,to){const at=this.now();if(!time(from)||!time(to)||to<=this.started||to<=from)return;from=Math.max(this.started,Math.min(from,at));to=Math.min(to,at+2001);if(to<=from)return;if(this.#sourceLoss&&from>=this.#sourceLoss.from&&to<=this.#sourceLoss.to)return;this.#sourceLoss={from:Math.min(from,this.#sourceLoss?.from??from),to:Math.max(to,this.#sourceLoss?.to??to)};this.buffer.markLoss(from,to-1);}
 observeCoverage({admissions,metadata}){const bindingValid=Number.isSafeInteger(admissions)&&admissions>=0&&this.#consideredAdmissions===admissions;this.#consideredAdmissions=0;const valid=this.quality.observe({metadata,bindingValid});if(!valid){this.#collectorLoss(this.started,this.now()+1);return false;}let from=Infinity,to=0,gaps=0;
  for(const meta of metadata){const w=meta.coverageWindow;if(meta.coverage==null||!w)continue;if(w.status!=='in-progress'&&(w.mode!=='live'||w.status!=='bounded'||meta.coverage!=='cursor-window')){from=Math.min(from,w.from);to=Math.max(to,w.to+1);}
   for(const gap of meta.gaps){if(++gaps>L.coverageGaps){this.quality.loss(this.started,this.now()+1);this.#collectorLoss(this.started,this.now()+1);return false;}from=Math.min(from,gap.from);to=Math.max(to,gap.to===gap.from?gap.to+1:gap.to);}
  }if(Number.isFinite(from))this.#collectorLoss(from,to);return true;
 }
 windowQuality(namespace,from,to,collector){if(!this.kinds.includes(namespace?.kind)||!this.scopes.includes(namespace?.scope?.kind)||namespace.kind==='registrable-domain'&&(namespace.pslSha256!==this.pslSha256||namespace.includePrivate!==this.includePrivate))throw TypeError('Unconfigured First Seen namespace');return this.quality.report(namespace,from,to,collector);}
 dropAdmissions(range){if(range?.phase==='admission'&&Number.isSafeInteger(range.count)&&range.count>=0)this.#consider(range.count);if(time(range?.from)&&time(range?.to)&&range.from<=range.to){this.#counts.dropped+=Number.isSafeInteger(range.count)&&range.count>=0?range.count:1;const from=Math.min(range.from,this.now()+2000),to=Math.min(range.to,this.now()+2000);this.quality.loss(from,to+1);this.buffer.markLoss(from,to);}else this.#loss(this.now());}
 unavailable(batch){this.lastError='security-first-seen-postcommit-error';if(Array.isArray(batch))for(const item of batch.slice(0,L.admissions)){const old=this.pending.get(item?.id);if(old)this.pending.delete(item.id);this.#loss(old?.timestamp??item?.timestamp??this.now());}else this.#loss(this.now());}
 discardPending(){for(const item of this.pending.values())this.#loss(item.timestamp);this.pending.clear();}
 async tick(options){if(this.#stopping)return {state:'stopping'};this.#expire();return await this.idle()?this.buffer.tick(options):{state:'capture-busy'};}
 async flush(options){if(this.#stopping)return {state:'stopping'};this.#expire();return await this.idle()?this.buffer.flush(options):{state:'capture-busy'};}
 reconcile(options){return this.#stopping?Promise.resolve({state:'stopping'}):this.buffer.reconcile(options);}
 stats(){return {...this.#counts,quality:this.quality.stats(),catalog:this.catalog.stats(),sourceLossRange:this.#sourceLoss?{...this.#sourceLoss}:null,pending:this.pending.size,seen:this.#seen.size,seenBytes:this.#seenBytes,queued:this.#queue.length,queuedBytes:this.#queueBytes,scheduled:this.#scheduled,stopping:this.#stopping,lastError:this.lastError??null,buffer:this.buffer.stats(),completeTraffic:false,eligibleForAlert:false};}
 close(options={}){this.#closing??=(async()=>{this.#stopping=true;this.discardPending();await this.idle();for(const item of this.#queue)this.#loss(item.event.timestamp);this.#queue=[];this.#queueBytes=0;this.#seen.clear();this.#seenBytes=0;this.catalog.clear();return this.buffer.close(options);})();return this.#closing;}
}
