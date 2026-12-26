import {createHash} from 'node:crypto';import {securityGapIdentity} from './security-core-gap.js';
const fail=code=>{throw Object.assign(Error(code),{code});};
export function recoveryRevision(store,row,state){
 securityGapIdentity({version:1,instance:store.instance,fromMs:row.from_ms,toMs:row.from_ms+store.width,sequence:row.sequence,checkpointHash:row.hash,epoch:state.epoch});
 if(['pending','incomplete','finalized','consumed'].some(k=>![0,1].includes(row[k])))fail('security-core-invalid-recovery-state');
 // Opaque optimistic-concurrency token, not authentication. Owner changes invalidate previews.
 return createHash('sha256').update(JSON.stringify([state.owner,state.epoch,store.instance,store.width,row.from_ms,row.sequence,row.hash,row.pending,row.incomplete,row.finalized,row.consumed])).digest('hex');
}
export function readSecurityRecoveryState(store,accumulator=null){
 let state,rows;store.db.exec('BEGIN');try{state=store.state();if(state.owner!==store.owner)fail('security-core-stale-writer');
 rows=store.db.prepare("SELECT from_ms,sequence,CASE WHEN length(hash)>64 THEN '' ELSE hash END hash,pending,incomplete,finalized,consumed FROM hot ORDER BY from_ms LIMIT 3").all();if(rows.length>2)fail('security-core-invalid-recovery-state');store.db.exec('COMMIT');}catch(e){if(store.db.isTransaction)store.db.exec('ROLLBACK');throw e;}
 const at=store.now(),items=rows.map(row=>{const revision=recoveryRevision(store,row,state),buffer=accumulator?.buffers.get(row.from_ms),recoverableBuffer=Boolean(buffer&&!buffer.invalid),closed=at>=row.from_ms+store.width+120000,eligible=closed&&!row.consumed&&Boolean(row.pending||row.incomplete)&&!recoverableBuffer;
 return {fromMs:row.from_ms,toMs:row.from_ms+store.width,pending:Boolean(row.pending),incomplete:Boolean(row.incomplete),consumed:Boolean(row.consumed),eligible,reason:row.consumed?'already-consumed':recoverableBuffer?'buffer-recoverable':!closed?'awaiting-lateness':!row.pending&&!row.incomplete?'healthy-window':'explicit-gap-required',revision};});
 return {version:1,instance:store.instance,epoch:state.epoch,items,completeTraffic:false,automatic:false};
}
export function normalizeGapRecoveryRequest(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='confirmation,fromMs,revision'||!Number.isSafeInteger(input.fromMs)||input.fromMs<0||input.fromMs>8.64e15-3600000||input.fromMs%300000||typeof input.revision!=='string'||!/^[a-f0-9]{64}$/.test(input.revision)||input.confirmation!=='mark-gap')fail('security-core-invalid-recovery-request');return input;
}
