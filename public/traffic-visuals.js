import { buildGeographyHeatmap } from './geography-heatmap.js';
export function observedCellKey(message){
 const d=message?.destination;
 if(message?.data?.provenance!=='observed'||typeof d?.geoSource!=='string'||!d.geoSource.trim()||
  !Number.isFinite(d.lat)||!Number.isFinite(d.lng)||Math.abs(d.lat)>90||Math.abs(d.lng)>180)return null;
 return Math.floor((d.lng===180?-180:d.lng)+180)+','+Math.min(179,Math.floor(d.lat+90));
}
export function buildTrafficVolume(snapshot){
 const result=buildGeographyHeatmap(snapshot),cells=new Map();
 if(result.state==='ready')for(const point of result.data.features){
  const [lng,lat]=point.geometry.coordinates;cells.set(Math.floor(lng+180)+','+Math.floor(lat+90),point.properties.hits);
 }
 return {...result,cells,transport:Object.fromEntries(['pending','incomplete','omitted','evicted','unknown'].map(key=>[key,
  Number.isSafeInteger(snapshot[key])&&snapshot[key]>=0?snapshot[key]:null]))};
}
export function volumeWidth(volume,key){
 if(volume?.state!=='ready'||!key||!volume.maxHits)return 1;
 const hits=volume.cells.get(key);return hits?1+2*hits/volume.maxHits:1;
}
const NORMAL=Object.freeze({level:'normal',reason:null,stride:1,pulses:true,labels:true,glow:true,static:false});
const REDUCED=Object.freeze({level:'reduced',reason:'arc-occupancy',stride:2,pulses:false,labels:false,glow:false,static:false});
const MOTION=Object.freeze({level:'reduced',reason:'reduced-motion',stride:4,pulses:false,labels:false,glow:false,static:true});
export class AdaptiveVisualDetail{
 constructor(){this.reset();}
 reset(){this.reduced=false;this.lowSince=null;return NORMAL;}
 update({enabled=false,active=0,cap=100,reducedMotion=false,now=0}={}){
  if(enabled!==true)return this.reset();
  if(!Number.isInteger(active)||active<0||!Number.isFinite(cap)||cap<1||!Number.isFinite(now))throw TypeError('Invalid visual budget');
  if(reducedMotion){this.reset();return MOTION;}
  const pressure=active/cap;
  if(pressure>=.8){this.reduced=true;this.lowSince=null;}
  else if(this.reduced&&pressure<=.5){
   if(this.lowSince===null||now<this.lowSince)this.lowSince=now;
   if(now-this.lowSince>=1500)this.reset();
  }else this.lowSince=null;
  return this.reduced?REDUCED:NORMAL;
 }
}
export function simplifyArcSegment(points,stride=1,from=0,to=points.length){
 if(stride===1)return from===0&&to===points.length?points:points.slice(from,to);
 if(to-from<3)return points.slice(from,to);
 const result=[];
 for(let index=from;index<to-1;index+=stride)result.push(points[index]);
 result.push(points[to-1]);return result;
}
export function arcDetailPoints(arc,stride=1){
 if(stride!==2&&stride!==4)return arc.pts;
 arc.visualPoints??={};
 return arc.visualPoints[stride]??=simplifyArcSegment(arc.pts,stride);
}
