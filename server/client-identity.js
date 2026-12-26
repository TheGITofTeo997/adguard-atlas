import {canonicalObservedAddress} from './network-segments.js';
export const clientIdentityFail=code=>{const error=Error(code);error.code=code;throw error;};
export function normalizeClientInstance(instance){
 if(typeof instance!=='string'||!instance.trim()||instance.length>128||/[\p{Cc}\p{Cf}]/u.test(instance))clientIdentityFail('client-history-invalid-instance');
 return instance;
}
export function observedClientIdentity(instance,input){
 normalizeClientInstance(instance);
 const parsed=canonicalObservedAddress(input);
 if(!parsed)clientIdentityFail('client-history-invalid-address');
 if(parsed.family===4&&(parsed.address==='0.0.0.0'||Number(parsed.address.split('.')[0])>=224)||parsed.family===6&&(parsed.address==='::'||parsed.address.startsWith('ff')))clientIdentityFail('client-history-non-unicast-address');
 return Object.freeze({version:1,scope:'observed-address-per-instance',instance,address:parsed.address,family:parsed.family,key:JSON.stringify([instance,parsed.address]),deviceIdentityKnown:false});
}
export function normalizeClientDirectoryRequest(input={},instance){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['limit','after'].includes(k)))clientIdentityFail('client-history-invalid-request');
 const limit=input.limit??32,after=input.after??null;if(!Number.isInteger(limit)||limit<1||limit>64)clientIdentityFail('client-history-directory-budget');
 if(after!==null){
  if(typeof after!=='object'||Array.isArray(after)||Object.keys(after).length!==2||!Object.hasOwn(after,'client')||!Object.hasOwn(after,'lastMs')||!Number.isSafeInteger(after.lastMs)||after.lastMs<0)clientIdentityFail('client-history-invalid-cursor');
  let client;try{client=observedClientIdentity(instance,after.client).address;}catch{clientIdentityFail('client-history-invalid-cursor');}return {limit,after:{client,lastMs:after.lastMs}};
 }return {limit,after:null};
}
