import {normalizeVolumeRule} from './security-volume.js';
import {normalizeClientInstance} from './client-identity.js';
const validTime=n=>Number.isSafeInteger(n)&&n>=0&&n<=8.64e15,fail=()=>{throw Object.assign(Error('security-core-invalid-coverage'),{code:'security-core-invalid-coverage'});};
// RAM provenance for at most3 recent windows. Never certifies upstream log completeness.
export class SecurityWindowQuality{
 constructor({instance,bucketMinutes=5,now=Date.now}={}){normalizeClientInstance(instance);normalizeVolumeRule({bucketMinutes});if(bucketMinutes<5||!validTime(now()))fail();Object.assign(this,{instance,now,width:bucketMinutes*60000,started:now()});this.windows=new Map();}
 retain(){const at=this.now();if(!validTime(at))fail();const current=Math.floor(at/this.width)*this.width;for(const from of this.windows.keys())if(from<current-2*this.width||from>current)this.windows.delete(from);return current;}
 row(from){if(!this.windows.has(from))this.windows.set(from,{intervals:[],loss:false,uncertain:false,reason:null});return this.windows.get(from);}
 intersect(from,to,visit){const current=this.retain();for(let start=current-2*this.width;start<=current;start+=this.width)if(from<start+this.width&&to>start)visit(this.row(start),Math.max(from,start),Math.min(to,start+this.width));}
 loss(from,to){if(!validTime(from)||!validTime(to)||from>=to)fail();this.intersect(from,to,r=>{r.loss=true;});}
 observe(batch){try{this.#observeBatch(batch);}catch(error){const current=Math.floor(this.now()/this.width)*this.width;this.intersect(Math.max(0,current-2*this.width),current+this.width,row=>{row.uncertain=true;row.reason='invalid-provenance';row.intervals=[];});throw error;}}
 #observeBatch(batch){
  if(!validTime(this.now())||!Array.isArray(batch)||batch.length>100)fail();
  for(const meta of batch){if(!meta||typeof meta!=='object')fail();const w=meta.coverageWindow;if(meta.coverage==null||w==null&&meta.coverage==='initializing')continue;
   if(!w||!validTime(w.from)||!validTime(w.to)||w.from>w.to||w.to>this.now()+2000||!validTime(meta.lastSuccess)||meta.lastSuccess>this.now()+2000||!['live','backfill','unknown'].includes(w.mode)||!['bounded','unknown','in-progress'].includes(w.status)||!['cursor-window','unverified-upstream-end','uncertain-timestamp-boundary'].includes(meta.coverage)||!Array.isArray(meta.gaps)||meta.gaps.length>100)fail();
   // Partial pagination can later finish; it supplies no positive attestation yet.
   const positive=w.mode==='live'&&w.status==='bounded'&&meta.coverage==='cursor-window';
   if(w.status!=='in-progress')this.intersect(w.from,positive?w.to:Math.min(w.to+1,8.64e15),(row,from,to)=>{
    if(w.mode!=='live'||w.status!=='bounded'||meta.coverage!=='cursor-window'){row.uncertain=true;row.reason=w.mode!=='live'?'acquisition-'+w.mode:meta.coverage;return;}
    if(row.uncertain)return;const ranges=[...row.intervals,[from,to]].sort((a,b)=>a[0]-b[0]),merged=[];
    for(const interval of ranges){const previous=merged.at(-1);if(previous&&interval[0]<=previous[1])previous[1]=Math.max(previous[1],interval[1]);else merged.push([...interval]);}
    if(merged.length>64){row.intervals=[];row.uncertain=true;row.reason='interval-budget';}else row.intervals=merged;
   });
   for(const gap of meta.gaps){if(!validTime(gap?.from)||!validTime(gap?.to)||gap.from>gap.to)fail();const to=gap.to===gap.from?Math.min(8.64e15,gap.to+1):gap.to;this.intersect(gap.from,to,row=>{row.loss=true;});}
  }
 }
 quality(from,to,{collector,capture}={}){
  const at=this.now();if(!validTime(at)||!validTime(from)||!validTime(to)||from%this.width||to!==from+this.width)fail();
  const source=collectorQualityState(collector,this.instance,at),current=Math.floor(at/this.width)*this.width,row=from>=current-2*this.width&&from<=current?this.windows.get(from):null;
  const pending=Boolean(capture&&[...capture.pending.values(),...capture.queue.map(r=>r.timestampMs),...(capture.activeRows??[]).map(r=>r.timestampMs)].some(t=>t>=from&&t<to));
  const eligibleFrom=(Math.floor(this.started/this.width)+1)*this.width;
  const loss=Boolean(row?.loss||capture?.lossRange&&capture.lossRange.from<to&&capture.lossRange.to>from),full=from>=eligibleFrom&&row&&!row.uncertain&&row.intervals.length===1&&row.intervals[0][0]===from&&row.intervals[0][1]===to;
  const coverage=loss?'gapped':full?'observed':'unknown';
  const reason=pending?'capture-pending':source!=='ready'?'collector-'+source:loss?'capture-or-collector-gap':from<eligibleFrom?'startup-window':!row?'not-retained':row.reason??(!full?'coverage-hole':at<to+120000?'awaiting-lateness':'captured-window');
  return {fromMs:from,toMs:to,coverage,collector:pending&&source==='ready'?'degraded':source,state:pending?'pending':source!=='ready'?'degraded':coverage,reason,provenance:{scope:'captured-passive-cursor-windows',completeTraffic:false,fromCaptureStart:from>=eligibleFrom,retained:Boolean(row),pending,loss,intervals:row?.intervals.length??0,reason:row?.reason??null,closed:at>=to+120000}};
 }
}
export function collectorQualityState(collector,instance,now){
 if(!collector||collector.instance!==instance||!validTime(now))return 'offline';
 if(collector.stopping||collector.inFlight||collector.bufferedEvents||collector.pages?.length||collector.storagePause||collector.lastFlushError||collector.ownScanStarted!==null&&collector.ownScanStarted!==undefined)return 'degraded';
 if(!validTime(collector.continuousThrough)||!Number.isFinite(collector.liveWindowMs)||collector.liveWindowMs<1||now<collector.continuousThrough||now-collector.continuousThrough>collector.liveWindowMs)return 'offline';
 return 'ready';
}
