import { regionForTerritory } from './territory-regions.js';
export function normalizeCountryWatchlist(input=[]){
 if(!Array.isArray(input)||input.length>64)throw TypeError('At most 64 territories are supported');
 const codes=input.map(code=>{
  if(typeof code!=='string')throw TypeError('Invalid territory code');
  const normalized=code.trim().toUpperCase();
  if(!regionForTerritory(normalized))throw TypeError('Unrecognized territory code');
  return normalized;
 });
 return [...new Set(codes)].sort();
}
export class CountryWatchlist {
 constructor({now=Date.now}={}){this.now=now;this.codes=[];this.noticesEnabled=false;this.armedAt=now();this.seen=new Set();this.notices=[];this.omitted=0;}
 configure(codes,notices=false,snapshot={queries:[]}){
  const valid=normalizeCountryWatchlist(codes);
  if(typeof notices!=='boolean')throw TypeError('Invalid notice preference');
  this.codes=valid;this.noticesEnabled=notices;this.seed(snapshot);
 }
 seed(snapshot={queries:[]}){
  this.armedAt=this.now()+1;this.seen.clear();
  for(const row of snapshot.queries??[])if(typeof row.id==='string')this.remember(row.id);
 }
 remember(id){this.seen.add(id);if(this.seen.size>2000)this.seen.delete(this.seen.values().next().value);}
 update(snapshot){
  if(!snapshot||!Array.isArray(snapshot.queries)||snapshot.queries.length>1000)throw TypeError('Invalid watchlist snapshot');
  const hits=new Map(this.codes.map(code=>[code,0]));let unknownQueries=0;
  for(const row of snapshot.queries){
   if(!Array.isArray(row.messages)||row.messages.length>64)throw TypeError('Invalid watchlist query');
   const fresh=!this.seen.has(row.id);this.remember(row.id);
   if(row.query?.filtered)continue;
   const observed=new Set();let unknown=false;
   for(const message of row.messages){
    const d=message.destination;
    if(message.data?.provenance!=='observed'||typeof d?.geoSource!=='string'||!d.geoSource.trim()||!regionForTerritory(d.countryCode)){unknown=true;continue;}
    observed.add(d.countryCode.toUpperCase());
   }
   if(unknown||!observed.size)unknownQueries++;
   for(const code of observed){
    if(!hits.has(code))continue;
    hits.set(code,hits.get(code)+1);
    if(this.noticesEnabled&&fresh&&row.query?.acquisitionMode==='live'&&Number.isFinite(row.receivedAt)&&row.receivedAt>=this.armedAt&&row.query.timestampMs>=this.armedAt&&row.query.timestampMs<=this.now()+2000){
     if(this.notices.length>=50){this.notices.shift();this.omitted++;}
     this.notices.push({code,at:this.now(),timestampMs:row.query.timestampMs,id:row.id});
    }
   }
  }
  return {coverage:'partial',unit:'distinct-query-country-hit',rows:[...hits].map(([code,hits])=>({code,hits})),
    unknownQueries,notices:this.notices.map(row=>({...row})),omittedNotices:this.omitted};
 }
 clearNotices(){this.notices=[];this.omitted=0;}
}
