import fs from 'node:fs';
import {observedClientIdentity} from './client-identity.js';
import {normalizeClientName} from './client-metadata.js';
export const CLIENT_NAMES_BUDGET=Object.freeze({rows:500,bytes:32768,settingsBytes:262144,intervalMs:60000});
export function createClientNamesCapture(options={}){if(options.enabled!==true||options.mode!=='continuous'||options.metadata?.namesEnabled!==true)return null;return new ClientNamesCapture(options);}
// Observer is RAM-only. Explicit maintenance uses the existing settings atomic writer.
export class ClientNamesCapture{
 constructor({metadata,settingsFile,available=()=>false,now=Date.now}){Object.assign(this,{metadata,settingsFile,available,now});this.closed=false;this.lastAttempt=null;this.pages=0;this.accepted=0;this.missing=0;this.invalid=0;this.overflow=0;this.errors=0;this.flushes=0;this.deferred=0;this.lastError=null;this.emptyNames=0;this.conflictingNames=0;this.refusedPages=0;}
 observePage(rows){
  if(this.closed)return;this.pages++;if(!Array.isArray(rows)){this.invalid++;return;}
  if(rows.length>CLIENT_NAMES_BUDGET.rows){this.overflow+=rows.length-CLIENT_NAMES_BUDGET.rows;this.refusedPages++;return;}
  const grouped=new Map();let bytes=0;
  for(const row of rows){
   const raw=row?.client_info?.name;if(raw===undefined||raw===null){this.missing++;continue;}
   let client,name;try{if(typeof row?.client!=='string'||row.client.length>64)throw Error();client=observedClientIdentity(this.metadata.instance,row.client).address;name=raw===''?null:normalizeClientName(raw);}catch{this.invalid++;continue;}
   if(name===null)this.emptyNames++;
   const old=grouped.get(client);if(old){if(old.name!==name){old.conflict=true;old.name=null;}continue;}
   const size=Buffer.byteLength(client)+Buffer.byteLength(name??'')+64;if(bytes+size>CLIENT_NAMES_BUDGET.bytes){this.overflow++;this.refusedPages++;return;}bytes+=size;grouped.set(client,{name,conflict:false});
  }
  for(const [client,value]of grouped){if(value.conflict)this.conflictingNames++;
   try{if(value.conflict||value.name===null)this.metadata.forgetPassive(client);else if(this.metadata.observePassive({client,name:value.name}))this.accepted++;}catch{this.errors++;this.lastError='client-names-observer-error';}
  }
 }
 flush(final=false){
  const at=this.now();if(!final&&this.lastAttempt!==null&&at-this.lastAttempt<CLIENT_NAMES_BUDGET.intervalMs)return {written:false};
  this.lastAttempt=at;
  try{
   if(this.available({final})!==true||this.metadata.store.persistent!==true||fs.statSync(this.settingsFile).size>CLIENT_NAMES_BUDGET.settingsBytes){this.deferred++;this.lastError='client-names-storage-deferred';return {written:false};}
   const result=this.metadata.flushNames({canWrite:next=>Buffer.byteLength(JSON.stringify({...this.metadata.store.data,clientMetadataNames:next}))<=CLIENT_NAMES_BUDGET.settingsBytes});
   if(result.written)this.flushes++;this.lastError=null;return result;
  }catch(error){if(error.code==='client-metadata-storage-deferred'){this.deferred++;this.lastError='client-names-settings-budget';}else{this.errors++;this.lastError='client-names-flush-failed';}return {written:false};}
 }
 tick(){return this.closed?{written:false}:this.flush();}
 close(){if(this.closed)return {written:false};this.closed=true;return this.flush(true);}
 stats(){return {enabled:true,pages:this.pages,accepted:this.accepted,missingNames:this.missing,emptyNames:this.emptyNames,conflictingNames:this.conflictingNames,refusedPages:this.refusedPages,invalidRows:this.invalid,overflowRows:this.overflow,errors:this.errors,flushes:this.flushes,deferred:this.deferred,lastError:this.lastError,pendingNames:this.metadata.stats().pendingNames,metadata:this.metadata.stats(),closed:this.closed};}
}
