import {createHash} from 'node:crypto';import {normalizeClientInstance} from './client-identity.js';
const fail=()=>{throw Object.assign(Error('security-core-invalid-gap-ticket'),{code:'security-core-invalid-gap-ticket'});};
export function securityGapIdentity(ticket){
 const keys=['version','instance','fromMs','toMs','sequence','checkpointHash','epoch'];if(!ticket||typeof ticket!=='object'||Array.isArray(ticket)||Object.keys(ticket).length!==keys.length||keys.some(k=>!Object.hasOwn(ticket,k)))fail();
 normalizeClientInstance(ticket.instance);const {fromMs,toMs,sequence,checkpointHash,epoch}=ticket,width=toMs-fromMs;
 if(ticket.version!==1||!Number.isSafeInteger(fromMs)||fromMs<0||!Number.isSafeInteger(toMs)||toMs>8.64e15||![300000,600000,900000,1800000,3600000].includes(width)||fromMs%width||!Number.isSafeInteger(sequence)||sequence<0||!Number.isSafeInteger(epoch)||epoch<1||(sequence===0?checkpointHash!==null:typeof checkpointHash!=='string'||!/^[a-f0-9]{64}$/.test(checkpointHash)))fail();
 // Epoch may advance after a crash. Window identity/fingerprint remain stable across that retry.
 const body=JSON.stringify([ticket.instance,fromMs,toMs,sequence,checkpointHash]),digest=value=>createHash('sha256').update(value).digest('hex');
 return {eventId:digest('atlas-gap-recovery-v1\n'+body),fingerprint:digest(body)};
}
