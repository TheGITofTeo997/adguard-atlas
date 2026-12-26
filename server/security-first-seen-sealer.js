import {normalizeFirstSeenNamespace} from './security-first-seen-data.js';
import {normalizeFirstSeenSealRequest,FIRST_SEEN_WINDOW_LIMITS as W} from './security-first-seen-windows.js';

export const FIRST_SEEN_SEALER_LIMITS=Object.freeze({namespaces:768,catalogBytes:524288,windows:3,attempts:2304,checks:64,seals:4,cpuMs:5});
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.split(' ').sort().join(',');
const L=FIRST_SEEN_SEALER_LIMITS,time=n=>Number.isSafeInteger(n)&&n>=0&&n<8.64e15;
// RAM config catalog only. No raw names/history, timer, IO or automatic database reads.
export class FirstSeenSealCatalog{
 #rows=new Map();#bytes=0;#current=null;#refused=0;
 constructor({instance,now=Date.now}){Object.assign(this,{instance,now});}
 retain(){const current=Math.floor(this.now()/W.widthMs)*W.widthMs;if(current!==this.#current){for(const [key,row]of this.#rows)if(!row.fixed&&row.lastWindow<current-2*W.widthMs){this.#rows.delete(key);this.#bytes-=row.bytes;}this.#current=current;}return current;}
 register(namespace,timestamp,{fixed=false}={}){if(!time(timestamp))throw TypeError('Invalid seal catalog time');this.retain();const n=normalizeFirstSeenNamespace(namespace);if(n.config.instance!==this.instance)throw TypeError('Invalid seal catalog instance');const from=Math.floor(timestamp/W.widthMs)*W.widthMs,old=this.#rows.get(n.key);if(old){old.lastWindow=Math.max(old.lastWindow,from);return true;}const bytes=2*Buffer.byteLength(n.payload)+192;if(this.#rows.size>=L.namespaces||this.#bytes+bytes>L.catalogBytes){this.#refused++;return false;}this.#rows.set(n.key,{key:n.key,config:n.config,lastWindow:from,bytes,fixed});this.#bytes+=bytes;return true;}
 entries(){this.retain();return this.#rows.values();}
 stats(){this.retain();return {namespaces:this.#rows.size,accountedBytes:this.#bytes,refused:this.#refused};}
 clear(){this.#rows.clear();this.#bytes=0;}
}

// Called only by the existing runtime owner after primary work has yielded.
export class SecurityFirstSeenSealer{
 #windows=new Map();#stopping=false;#counts={sealed:0,refused:0,unknown:0,checks:0};#last=null;
 constructor({capture,collector,now=Date.now,available=()=>false,onActivity=()=>{}}){Object.assign(this,{capture,collector,now,available,onActivity});}
 #allowed(signal){const b=this.capture.buffer.stats(),s=this.capture.service.stats();try{return !this.#stopping&&!signal?.aborted&&this.available()===true&&!b.reconciliationRequired&&!b.gapPending&&!b.running&&!s.inFlight&&!s.queued;}catch{return false;}}
 #retain(){const at=this.now();if(!time(at))throw TypeError('Invalid sealer clock');const current=Math.floor(at/W.widthMs)*W.widthMs;for(const from of this.#windows.keys())if(from<current-2*W.widthMs||from>=current)this.#windows.delete(from);return current;}
 #next(budget){const current=this.#retain(),start=(Math.floor(this.capture.started/W.widthMs)+1)*W.widthMs;
  for(let from=Math.max(start,current-2*W.widthMs);from<current;from+=W.widthMs){if(this.now()<from+W.widthMs+W.latenessMs)continue;const sourceBegan=performance.now(),source=this.capture.quality.source.quality(from,from+W.widthMs,{collector:this.collector});budget.cpuMs+=performance.now()-sourceBegan;if(source.coverage!=='observed'||source.collector!=='ready'||!source.provenance.closed)continue;let w=this.#windows.get(from);if(!w){w={done:new Set(),iterator:null};this.#windows.set(from,w);}if(w.done.size>=L.namespaces)continue;w.iterator??=this.capture.catalog.entries();
   while(budget.checks<L.checks&&budget.cpuMs<L.cpuMs){const began=performance.now(),next=w.iterator.next();if(next.done){w.iterator=null;break;}budget.checks++;this.#counts.checks++;const n=next.value;if(w.done.has(n.key)){budget.cpuMs+=performance.now()-began;continue;}
    const candidate=this.capture.windowQuality(n.config,from,from+W.widthMs,this.collector);budget.cpuMs+=performance.now()-began;if(candidate.readyForSeal)return {namespace:n.config,key:n.key,candidate,window:w};
    if(['gapped','scope-unknown','partial-location','classification-unknown','not-registered'].includes(candidate.state)){w.done.add(n.key);this.#counts.refused++;}
   }
  }return null;
 }
 #block(item,reason){if(item){item.window.done.add(item.key);this.capture.buffer.markLoss(item.candidate.fromMs,item.candidate.toMs-1);}this.capture.buffer.requireReconciliation(reason);this.#counts.unknown++;this.#last={state:'reconciliation-required',reason};return {state:'reconciliation-required'};}
 async #call(method,...args){const activity=()=>{const s=this.capture.service.stats();return JSON.stringify([s.starts,s.completed,s.timeouts,s.failures]);},before=activity();try{return await this.capture.service[method](...args);}catch{return {error:'security-first-seen-seal-adapter-error',outcome:method==='sealWindow'?'unknown':'failed'};}finally{if(activity()!==before)this.onActivity();}}
 async run(options={}){if(!this.#allowed(options.signal))return {state:'deferred'};const budget={checks:0,cpuMs:0},first=this.#next(budget);if(!first)return {state:'idle'};const before=this.capture.buffer.stats().recoveryRevision,status=await this.#call('status',options);
  if(status.error){if(status.outcome==='not-started'){first.window.iterator=null;return {state:'deferred'};}return this.#block(first,'security-first-seen-seal-status-unknown');}
  if(this.capture.buffer.stats().recoveryRevision!==before){first.window.iterator=null;return {state:'deferred'};}
  const anchorBegan=performance.now();if(!this.capture.buffer.anchor(status))return this.#block(first,'security-first-seen-seal-state-conflict');
  budget.cpuMs+=performance.now()-anchorBegan;const expectedState={generation:status.result.context.generation,lastSequence:status.result.lastSequence};let item=first,sealed=0;
  while(item&&sealed<L.seals){if(!this.#allowed(options.signal)){item.window.iterator=null;return {state:sealed?'sealed':'deferred'};}
   const prepareBegan=performance.now();item.candidate=this.capture.windowQuality(item.namespace,item.candidate.fromMs,item.candidate.toMs,this.collector);if(!item.candidate.readyForSeal){budget.cpuMs+=performance.now()-prepareBegan;item=this.#next(budget);continue;}
   const context=status.result.context,c=item.candidate;
   if(context.lastInterruptionAt!==null&&context.lastInterruptionAt>=c.captureStartedAtMs&&(context.gap===null||context.gap.fromMs<c.toMs&&context.gap.toMs>c.fromMs)){this.capture.quality.loss(c.fromMs,c.toMs);item.window.done.add(item.key);this.#counts.refused++;budget.cpuMs+=performance.now()-prepareBegan;item=this.#next(budget);continue;}
   const request={namespace:item.namespace,expectedState,candidate:c},normalized=normalizeFirstSeenSealRequest(request,this.capture.instance,this.now()),revision=this.capture.quality.revision(item.namespace,c.fromMs),lossRevision=this.capture.buffer.stats().recoveryRevision;
   budget.cpuMs+=performance.now()-prepareBegan;const reply=await this.#call('sealWindow',request,options),validateBegan=performance.now();
   if(reply.error){if(reply.outcome==='not-started'){item.window.iterator=null;return {state:sealed?'sealed':'deferred'};}return this.#block(item,'security-first-seen-seal-write-unknown');}
   if(this.capture.buffer.stats().recoveryRevision!==lossRevision||this.capture.quality.revision(item.namespace,c.fromMs)!==revision)return this.#block(item,'security-first-seen-seal-source-changed');
   const r=reply.result,v=r?.record,claim=normalized.claim;
   if(!exact(r,'namespace fromMs toMs durable completeTraffic eligibleForAlert firstEver state record duplicate')||!exact(v,'version namespace fromMs toMs captureStartedAtMs admitted queries expected excluded state generation atSequence createdAtMs source fingerprint')||v.version!==1||v.source!=='captured-passive-cursor-windows'||r.state!=='sealed-passive-window'||r.duplicate!==false||r.durable!==true||r.completeTraffic!==false||r.eligibleForAlert!==false||r.firstEver!==false||r.namespace!==item.key||r.fromMs!==c.fromMs||r.toMs!==c.toMs||v?.namespace!==item.key||v.generation!==expectedState.generation||v.atSequence!==expectedState.lastSequence||v.fingerprint!==normalized.fingerprint||Object.keys(claim).some(k=>v[k]!==claim[k])||!time(v.createdAtMs)||v.createdAtMs<c.toMs+W.latenessMs||v.createdAtMs>this.now()+2000)return this.#block(item,'security-first-seen-seal-receipt-protocol');
   budget.cpuMs+=performance.now()-validateBegan;item.window.done.add(item.key);sealed++;this.#counts.sealed++;this.#last={state:'sealed',atMs:this.now()};item=sealed<L.seals?this.#next(budget):null;
  }return {state:sealed?'sealed':'idle'};
 }
 stats(){this.#retain();return {...this.#counts,windows:this.#windows.size,attempts:[...this.#windows.values()].reduce((n,w)=>n+w.done.size,0),catalog:this.capture.catalog.stats(),stopping:this.#stopping,last:this.#last,completeTraffic:false,eligibleForAlert:false};}
 stop(){this.#stopping=true;}
}
