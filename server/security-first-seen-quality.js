import {normalizeFirstSeenNamespace} from './security-first-seen-data.js';
import {validateFirstSeenCopySummary} from './security-first-seen-copies.js';
import {SecurityWindowQuality} from './security-core-quality.js';

export const FIRST_SEEN_QUALITY_LIMITS=Object.freeze({widthMs:300000,rows:2304,channels:768,bytes:2097152,queries:65536,copies:1048576});
const L=FIRST_SEEN_QUALITY_LIMITS,safe=n=>Number.isSafeInteger(n)&&n>=0,time=n=>safe(n)&&n<8.64e15;
// Ephemeral obligations, not a seal or a history. No event names, IO, replay or timer.
export class FirstSeenAdmissionQuality{
 #windows=new Map();#rows=0;#bytes=0;#generation=null;#sequence=null;#lastClock;#invalidBefore=0;
 constructor({instance,now=Date.now}){this.source=new SecurityWindowQuality({instance,now});Object.assign(this,{instance,now});this.#lastClock=now();}
 #retain(){const at=this.now();if(!time(at)||at<this.#lastClock){this.#invalidBefore=Math.max(this.#invalidBefore,(Math.floor(this.#lastClock/L.widthMs)+2)*L.widthMs);for(const w of this.#windows.values())w.loss=true;throw Error('security-first-seen-quality-clock');}this.#lastClock=at;const current=Math.floor(at/L.widthMs)*L.widthMs;for(const [from,w]of this.#windows)if(from<current-2*L.widthMs||from>current+L.widthMs){this.#rows-=w.rows.size;this.#bytes-=w.bytes;this.#windows.delete(from);}return current;}
 #window(timestamp){const current=this.#retain();if(!time(timestamp))throw TypeError('Invalid quality timestamp');const from=Math.floor(timestamp/L.widthMs)*L.widthMs;if(from<current-2*L.widthMs||from>current+L.widthMs)return null;if(!this.#windows.has(from))this.#windows.set(from,{rows:new Map(),bytes:0,admitted:0,settled:0,missing:new Set(),loss:false});return this.#windows.get(from);}
 #namespace(value){const ns=normalizeFirstSeenNamespace(value);if(ns.config.instance!==this.instance)throw TypeError('Wrong quality instance');return ns;}
 admit(timestamp){const w=this.#window(timestamp);if(!w)return false;if(w.admitted>=L.queries){w.loss=true;return false;}w.admitted++;return true;}
 resolve(timestamp,channels,observations,missingScopes=[]){const w=this.#window(timestamp);if(!w)return false;
  try{if(w.settled>=w.admitted||!Array.isArray(channels)||channels.length>9||!Array.isArray(observations)||observations.length>128||!Array.isArray(missingScopes)||missingScopes.length>2||missingScopes.some(s=>!['client','segment'].includes(s)))throw Error();
   const counts=new Map(),cache=new WeakMap(),nsOf=value=>{let ns=cache.get(value);if(!ns){ns=this.#namespace(value);cache.set(value,ns);}return ns;};
   for(const input of observations){if(input.atMs!==timestamp)throw Error();const ns=nsOf(input.namespace);counts.set(ns.key,(counts.get(ns.key)??0)+1);}
   const staged=new Map();let addedBytes=0;
   for(const channel of channels){const ns=nsOf(channel.namespace),old=w.rows.get(ns.key);if(staged.has(ns.key)||!safe(channel.expected)||channel.expected>32||typeof channel.partial!=='boolean'||typeof channel.excluded!=='boolean'||(counts.get(ns.key)??0)!==channel.expected||channel.excluded&&channel.expected!==0||(old?.expected??0)+channel.expected>L.copies)throw Error();
    const size=2*Buffer.byteLength(ns.payload)+256;if(!old)addedBytes+=size;staged.set(ns.key,{old,size,channel});counts.delete(ns.key);
   }
   const additions=[...staged.values()].filter(r=>!r.old).length;if(counts.size||w.rows.size+additions>L.channels||this.#rows+additions>L.rows||this.#bytes+addedBytes>L.bytes)throw Error();
   for(const [key,{old,size,channel}]of staged){const row=old??{expected:0,confirmed:0,unknown:0,queries:0,excluded:0,partial:0,generation:null};row.expected+=channel.expected;row.queries++;row.excluded+=Number(channel.excluded);row.partial+=Number(channel.partial);if(!old){w.rows.set(key,row);this.#rows++;w.bytes+=size;this.#bytes+=size;}}
   for(const scope of missingScopes)w.missing.add(scope);w.settled++;return true;
  }catch{w.loss=true;return false;}
 }
 loss(from,to=from+1){const current=this.#retain();if(!time(from)||!time(to)||from>=to)throw TypeError('Invalid quality loss');for(let start=Math.max(0,current-2*L.widthMs);start<=current+L.widthMs;start+=L.widthMs)if(from<start+L.widthMs&&to>start)this.#window(start).loss=true;this.source.loss(from,to);}
 observe({metadata,bindingValid}){this.#retain();if(bindingValid!==true){const current=Math.floor(this.now()/L.widthMs)*L.widthMs;this.loss(Math.max(0,current-2*L.widthMs),current+2*L.widthMs);return false;}try{this.source.observe(metadata);return true;}catch{for(const w of this.#windows.values())w.loss=true;return false;}}
 state({generation,lastSequence}){this.#retain();if(!safe(generation)||generation<1||!safe(lastSequence))throw TypeError('Invalid quality state');if(this.#generation!==null&&(generation!==this.#generation||lastSequence!==this.#sequence)){const current=Math.floor(this.now()/L.widthMs)*L.widthMs;this.loss(Math.max(0,current-2*L.widthMs),current+2*L.widthMs);}this.#generation=generation;this.#sequence=lastSequence;}
 committed({generation,sequence,copies}){this.#retain();validateFirstSeenCopySummary(copies);if(generation!==this.#generation||sequence!==this.#sequence+1){for(const w of this.#windows.values())w.loss=true;throw Error('security-first-seen-quality-sequence');}
  const updates=[];for(const copy of copies.windows){const w=this.#windows.get(copy.fromMs),row=w?.rows.get(copy.namespace);if(!w||!row){const current=Math.floor(this.now()/L.widthMs)*L.widthMs;if(copy.fromMs>=current-2*L.widthMs){if(w)w.loss=true;throw Error('security-first-seen-quality-unregistered');}continue;}if(row.generation!==null&&row.generation!==generation||row.confirmed+row.unknown+copy.represented+copy.unknown>row.expected){w.loss=true;throw Error('security-first-seen-quality-excess');}updates.push({row,copy});}
  for(const {row,copy}of updates){if(row.generation!==null&&row.generation!==generation)throw Error('security-first-seen-quality-generation');row.generation=generation;row.confirmed+=copy.represented;row.unknown+=copy.unknown;}this.#sequence=sequence;
 }
 report(namespace,fromMs,toMs,collector){this.#retain();const ns=this.#namespace(namespace),source=this.source.quality(fromMs,toMs,{collector}),w=this.#windows.get(fromMs),row=w?.rows.get(ns.key);
  let state=fromMs<this.#invalidBefore||w?.loss||source.coverage==='gapped'?'gapped':source.collector!=='ready'?'collector-unavailable':source.coverage!=='observed'||!source.provenance.closed?'collector-unknown':w&&w.admitted!==w.settled?'pending':w?.missing.has(ns.config.scope.kind)?'scope-unknown':row?.partial?'partial-location':row?.unknown?'classification-unknown':row&&row.expected!==row.confirmed+row.unknown?'copy-pending':row?'observed-copies':ns.config.scope.kind==='instance'&&(!w||w.admitted===0)?'captured-empty':'not-registered';
  if(state==='observed-copies'&&row.expected===0)state='captured-exclusions';const readyForSeal=['observed-copies','captured-empty','captured-exclusions'].includes(state);
  return {fromMs,toMs,state,readyForSeal,captureStartedAtMs:this.source.started,durable:false,completeTraffic:false,eligibleForAlert:false,admitted:w?.admitted??0,settled:w?.settled??0,queries:row?.queries??0,expected:row?.expected??0,confirmed:row?.confirmed??0,unknown:row?.unknown??0,excluded:row?.excluded??0,generation:row?.generation??null,source};
 }
 revision(namespace,fromMs){this.#retain();const ns=this.#namespace(namespace),w=this.#windows.get(fromMs),row=w?.rows.get(ns.key);this.source.retain();const source=this.source.windows.get(fromMs);return JSON.stringify([ns.key,fromMs,this.#generation,this.#sequence,this.#invalidBefore,w?[w.admitted,w.settled,w.loss,[...w.missing].sort()]:null,row??null,source??null]);}
 stats(){this.#retain();return {windows:this.#windows.size,rows:this.#rows,accountedBytes:this.#bytes,durable:false,completeTraffic:false,eligibleForAlert:false};}
}
