import {observedClientIdentity,normalizeClientInstance} from './client-identity.js';

export const CLIENT_METADATA_LIMITS=Object.freeze({overrides:256,names:512,pending:128,bytes:65536,idleMs:30*86400000,refreshMs:3600000});
export const CLIENT_ICONS=Object.freeze(['computer','phone','tablet','console','iot','server','router','other']);
const L=CLIENT_METADATA_LIMITS,fail=code=>{throw Object.assign(Error(code),{code});};
const order=(a,b)=>a<b?-1:a>b?1:0;
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
function exact(v,keys){if(!plain(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))fail('client-metadata-invalid-record');}
function label(value){if(typeof value!=='string'||value.length>128||/[\p{Cc}\p{Cf}]/u.test(value))fail('client-metadata-invalid-name');const name=value.normalize('NFKC').trim();if(!name||name.length>64)fail('client-metadata-invalid-name');return name;}
export {label as normalizeClientName};
function address(instance,client){try{return observedClientIdentity(instance,client);}catch{fail('client-metadata-invalid-client');}}
function timestamp(n){if(!Number.isSafeInteger(n)||n<0||n>8.64e15)fail('client-metadata-invalid-time');return n;}
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
const frozen=record=>Object.freeze({...record,entries:Object.freeze(record.entries.map(e=>Object.freeze(e)))});
function compileOverrides(value){
 exact(value,['version','revision','entries']);if(value.version!==1||!Number.isSafeInteger(value.revision)||value.revision<0||!Array.isArray(value.entries)||value.entries.length>L.overrides)fail('client-metadata-override-budget');
 const seen=new Set(),entries=value.entries.map(raw=>{exact(raw,['instance','client','alias','icon']);const id=address(raw.instance,raw.client);if(seen.has(id.key))fail('client-metadata-duplicate-client');seen.add(id.key);const alias=raw.alias===null?null:label(raw.alias),icon=raw.icon;if(icon!==null&&!CLIENT_ICONS.includes(icon)||alias===null&&icon===null)fail('client-metadata-invalid-override');return {instance:id.instance,client:id.address,alias,icon};});
 entries.sort((a,b)=>order(a.instance,b.instance)||order(a.client,b.client));const result={version:1,revision:value.revision,entries};if(bytes(result)>L.bytes)fail('client-metadata-byte-budget');return frozen(result);
}
function compileNames(value){
 exact(value,['version','entries']);if(value.version!==1||!Array.isArray(value.entries)||value.entries.length>L.names)fail('client-metadata-name-budget');
 const seen=new Set(),entries=value.entries.map(raw=>{exact(raw,['instance','client','name','observedAt','source']);const id=address(raw.instance,raw.client);if(seen.has(id.key))fail('client-metadata-duplicate-client');seen.add(id.key);if(raw.source!=='adguard-querylog')fail('client-metadata-invalid-source');return {instance:id.instance,client:id.address,name:label(raw.name),observedAt:timestamp(raw.observedAt),source:'adguard-querylog'};});
 const result={version:1,entries};if(bytes(result)>L.bytes)fail('client-metadata-byte-budget');return frozen(result);
}
const key=e=>JSON.stringify([e.instance,e.client]);

// Current display context only. Runtime manual overrides require Client History opt-in.
// Passive import requires a separate opt-in and bounded page/maintenance adapter.
export class ClientMetadata{
 constructor(store,instance,{namesEnabled=false,now=Date.now}={}){
  normalizeClientInstance(instance);Object.assign(this,{store,instance,now,namesEnabled:namesEnabled===true});
  this.pending=new Map();this.pendingClears=new Map();this.rejectedNames=0;this.droppedNames=0;this.nameEvictions=0;this.reload();
 }
 reindex(){this.overrideIndex=new Map(this.overrides.entries.map(e=>[key(e),e]));this.nameIndex=new Map(this.names.entries.map(e=>[key(e),e]));}
 reload(){const overrides=compileOverrides(this.store.data.clientMetadataOverrides===undefined?{version:1,revision:0,entries:[]}:this.store.data.clientMetadataOverrides),names=compileNames(this.store.data.clientMetadataNames===undefined?{version:1,entries:[]}:this.store.data.clientMetadataNames);this.overrides=overrides;this.names=names;this.reindex();return this.snapshot();}
 checkRevision(revision){if(!Number.isSafeInteger(revision)||revision!==this.overrides.revision||(this.store.data.clientMetadataOverrides?.revision??0)!==this.overrides.revision)fail('client-metadata-revision-conflict');if(revision===Number.MAX_SAFE_INTEGER)fail('client-metadata-revision-budget');}
 snapshot(){return Object.freeze({revision:this.overrides.revision,instance:this.instance,entries:Object.freeze(this.overrides.entries.filter(e=>e.instance===this.instance)),limits:L,icons:CLIENT_ICONS,identityScope:'observed-address-per-instance',deviceIdentityKnown:false,passiveNamesEnabled:this.namesEnabled});}
 set(client,patch,revision){
  this.checkRevision(revision);exact(patch,['alias','icon']);const id=address(this.instance,client),alias=patch.alias===null?null:label(patch.alias),icon=patch.icon;if(icon!==null&&!CLIENT_ICONS.includes(icon))fail('client-metadata-invalid-icon');
  const entries=this.overrides.entries.filter(e=>key(e)!==id.key);if(alias!==null||icon!==null)entries.push({instance:this.instance,client:id.address,alias,icon});
  const next=compileOverrides({version:1,revision:revision+1,entries});this.store.update({clientMetadataOverrides:next});this.overrides=next;this.reindex();return this.snapshot();
 }
 resolve(client){
  const id=address(this.instance,client),override=this.overrideIndex.get(id.key),at=timestamp(this.now()),saved=this.namesEnabled?this.nameIndex.get(id.key):null;
  const clear=this.namesEnabled?this.pendingClears.get(id.key):null,removing=clear&&(!saved||saved.observedAt<=clear.observedAt),observed=!removing&&saved&&saved.observedAt<=at&&saved.observedAt>at-L.idleMs?saved:null;
  return {state:'ready',instance:this.instance,client:id.address,revision:this.overrides.revision,displayName:override?.alias??observed?.name??id.address,alias:override?.alias??null,icon:override?.icon??null,nameSource:override?.alias?'manual-override':observed?'adguard-querylog':'observed-address',iconSource:override?.icon?'manual-override':null,
   observedName:observed?{name:observed.name,source:observed.source,observedAt:observed.observedAt}:null,nameObservationState:!this.namesEnabled?'disabled':removing?'pending-removal':this.pending.has(id.key)?'pending-update':observed?'recorded':'unavailable',passiveNamesEnabled:this.namesEnabled,identityScope:'observed-address-per-instance',deviceIdentityKnown:false};
 }
 // RAM-only callback for a future passive collector adapter. No file write or networking here.
 observePassive(input){
  if(!this.namesEnabled)return false;
  try{
   exact(input,['client','name']);const id=address(this.instance,input.client),name=label(input.name),at=timestamp(this.now()),old=this.pending.get(id.key)??this.nameIndex.get(id.key);
   const clear=this.pendingClears.get(id.key);if(clear&&at<clear.observedAt)return false;
   if(old?.name===name&&at>=old.observedAt&&at-old.observedAt<L.refreshMs){if(clear){this.pendingClears.delete(id.key);return true;}return false;}
   if(!this.pending.has(id.key)&&this.pending.size>=L.pending){this.droppedNames++;return false;}
   this.pending.set(id.key,{instance:this.instance,client:id.address,name,observedAt:at,source:'adguard-querylog'});this.pendingClears.delete(id.key);return true;
  }catch{this.rejectedNames++;return false;}
 }
 forgetPassive(client){
  if(!this.namesEnabled)return false;
  try{const id=address(this.instance,client),at=timestamp(this.now()),pending=this.pending.get(id.key),saved=this.nameIndex.get(id.key);if(pending&&pending.observedAt>at||saved&&saved.observedAt>at)return false;
   const removed=this.pending.delete(id.key);if(!saved)return removed;
   if(!this.pendingClears.has(id.key)&&this.pendingClears.size>=L.names){this.droppedNames++;return false;}
   this.pendingClears.set(id.key,{instance:this.instance,client:id.address,observedAt:at});return true;
  }catch{this.rejectedNames++;return false;}
 }
 flushNames({canWrite=()=>true}={}){
  if(!this.namesEnabled)return {written:false};const at=timestamp(this.now()),saved=compileNames(this.store.data.clientMetadataNames===undefined?{version:1,entries:[]}:this.store.data.clientMetadataNames),merged=new Map(saved.entries.filter(e=>e.observedAt>at-L.idleMs).map(e=>[key(e),e]));for(const [k,e]of this.pending)if(e.observedAt>at-L.idleMs&&(!merged.has(k)||e.observedAt>=merged.get(k).observedAt))merged.set(k,e);
  for(const [k,e]of this.pendingClears)if(merged.has(k)&&merged.get(k).observedAt<=e.observedAt)merged.delete(k);
  const candidates=[...merged.values()].sort((a,b)=>b.observedAt-a.observedAt||order(key(a),key(b))),entries=[];let size=bytes({version:1,entries:[]}),evicted=0;
  for(const entry of candidates){const n=bytes(entry)+(entries.length?1:0);if(entries.length>=L.names||size+n>L.bytes){evicted++;continue;}entries.push(entry);size+=n;}
  const next=compileNames({version:1,entries});if(JSON.stringify(next)===JSON.stringify(saved)){this.names=next;this.pending.clear();this.pendingClears.clear();this.nameEvictions+=evicted;this.reindex();return {written:false};}
  // Persist before publishing. Failed writes preserve both old visible names and the pending retry.
  if(canWrite(next)!==true)fail('client-metadata-storage-deferred');
  this.store.update({clientMetadataNames:next});this.names=next;this.pending.clear();this.pendingClears.clear();this.nameEvictions+=evicted;this.reindex();return {written:true,retained:entries.length,evicted};
 }
 stats(){return {passiveNamesEnabled:this.namesEnabled,pendingNames:this.pending.size,pendingNameRemovals:this.pendingClears.size,rejectedNames:this.rejectedNames,droppedNames:this.droppedNames,nameEvictions:this.nameEvictions,registeredOverrides:this.overrides.entries.filter(e=>e.instance===this.instance).length,registeredNames:this.names.entries.filter(e=>e.instance===this.instance).length};}
}
