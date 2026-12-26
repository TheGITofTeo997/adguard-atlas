import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveVisualDetail, buildTrafficVolume, observedCellKey, volumeWidth, simplifyArcSegment, arcDetailPoints } from '../public/traffic-visuals.js';
import { DEFAULTS,loadSettings } from '../public/config.js';
const message=(lat,lng,extra={})=>({data:{provenance:'observed'},destination:{lat,lng,geoSource:'Fixture',...extra}});
const query=messages=>({query:{filtered:false},messages});
test('volume uses one observed query-cell hit and cannot use arc count as query count',()=>{
 const snapshot={queries:[query([message(47,8),message(47.2,8.2),message(35,139)]),query([message(47,8)])],pending:2,incomplete:1,omitted:3,evicted:4,unknown:2};
 const before=JSON.stringify(snapshot),volume=buildTrafficVolume(snapshot);
 assert.equal(volume.hits,3);assert.equal(volume.locatedQueries,2);assert.equal(volume.maxHits,2);assert.equal(volume.cells.size,2);
 assert.equal(volumeWidth(volume,observedCellKey(message(47,8))),3);assert.equal(volumeWidth(volume,observedCellKey(message(35,139))),2);
 assert.deepEqual(volume.transport,{pending:2,incomplete:1,omitted:3,evicted:4,unknown:2});assert.equal(JSON.stringify(snapshot),before);
});
test('unknown, inferred, invalid and blocked evidence stays neutral with explicit coverage',()=>{
 const m=message(47,8);m.data.provenance='inferred';
 const volume=buildTrafficVolume({queries:[query([m]),query([message(91,0)]),query([message(47,8,{geoSource:null})]),{query:{filtered:true},messages:[message(47,8)]}]});
 assert.equal(volume.hits,0);assert.equal(volume.unknownQueries,3);assert.equal(volume.eligibleQueries,3);
 assert.equal(volumeWidth(volume,null),1);assert.equal(volume.transport.pending,null);
 for(const item of [m,message(91,0),message(0,181),message(1,1,{geoSource:null})])assert.equal(observedCellKey(item),null);
 assert.equal(observedCellKey(message(90,180)),observedCellKey(message(90,-180)));
});
test('too many cells refuses all emphasis instead of retaining a prefix',()=>{
 const volume=buildTrafficVolume({queries:Array.from({length:513},(_,i)=>query([message(Math.floor(i/360)-80,i%360-180)]))});
 assert.equal(volume.state,'budget-exceeded');assert.equal(volume.cells.size,0);assert.equal(volumeWidth(volume,'0,0'),1);
});
test('adaptive detail has occupancy hysteresis, sustained recovery and explicit opt-in reset',()=>{
 const controller=new AdaptiveVisualDetail();
 assert.equal(controller.update({active:100,cap:100}).level,'normal');
 assert.equal(controller.update({enabled:true,active:80,cap:100,now:0}).level,'reduced');
 assert.equal(controller.update({enabled:true,active:60,cap:100,now:5000}).level,'reduced');
 assert.equal(controller.update({enabled:true,active:50,cap:100,now:5100}).level,'reduced');
 assert.equal(controller.update({enabled:true,active:50,cap:100,now:6599}).level,'reduced');
 assert.equal(controller.update({enabled:true,active:50,cap:100,now:6600}).level,'normal');
 controller.update({enabled:true,active:100,cap:100});assert.equal(controller.update({enabled:false}).level,'normal');
 assert.equal(controller.update({enabled:true,active:1,cap:100}).level,'normal');
});
test('reduced motion is static only when enabled and saved effect preferences need no mutation',()=>{
 const controller=new AdaptiveVisualDetail(),prefs={pulse:true,labels:true,glow:4};
 const result=controller.update({enabled:true,reducedMotion:true,active:0,cap:100});
 assert.equal(result.static,true);assert.equal(result.stride,4);assert(!result.pulses&&!result.labels&&!result.glow);
 assert.deepEqual(prefs,{pulse:true,labels:true,glow:4});assert.equal(controller.update({reducedMotion:true}).static,false);
 const points=Array.from({length:49},(_,i)=>[i,i]);const simpler=simplifyArcSegment(points,2);
 assert.equal(simpler.length,25);assert.equal(simpler[0],points[0]);assert.equal(simpler.at(-1),points.at(-1));assert.equal(simplifyArcSegment(points,1),points);
});
test('new visual preferences default off and only literal true survives reload',()=>{
 assert.equal(DEFAULTS.volumeArcs,false);assert.equal(DEFAULTS.adaptiveArcs,false);
 const original=globalThis.localStorage;
 try{
  for(const value of [undefined,false,'true','false',1,true]){
   globalThis.localStorage={getItem:()=>JSON.stringify({volumeArcs:value,adaptiveArcs:value})};
   const prefs=loadSettings();assert.equal(prefs.volumeArcs,value===true);assert.equal(prefs.adaptiveArcs,value===true);
  }
 }finally{if(original===undefined)delete globalThis.localStorage;else globalThis.localStorage=original;}
});


test('detail geometry caches only two bounded levels and retains the original path',()=>{
 const arc={pts:Array.from({length:48},(_,i)=>[i,i])};
 assert.equal(arcDetailPoints(arc,1),arc.pts);assert.equal(arc.visualPoints,undefined);
 const half=arcDetailPoints(arc,2),quarter=arcDetailPoints(arc,4);
 assert.equal(half.length,25);assert.equal(quarter.length,13);assert.equal(arcDetailPoints(arc,2),half);
 assert.equal(half[0],arc.pts[0]);assert.equal(quarter.at(-1),arc.pts.at(-1));assert.equal(arc.pts.length,48);
 assert.equal(arcDetailPoints(arc,8),arc.pts);assert.equal(Object.keys(arc.visualPoints).length,2);
});
