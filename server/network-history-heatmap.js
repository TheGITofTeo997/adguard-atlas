import { buildGeographyHeatmap } from '../public/geography-heatmap.js';
import { networkFail } from './network-history-store.js';
// Reader has released its snapshot. Retained tuples contain no client/domain/IP.
export function heatmapNetworkHistory(history,{cancelled=()=>false,clock=()=>performance.now()}={}){
 const started=clock(),check=()=>{
  if(cancelled())networkFail('network-history-cancelled');
  if(clock()-started>50)networkFail('network-history-time-budget');
 };
 check();
 if(!history||!Array.isArray(history.rows)||history.rows.length>2048)networkFail('network-history-pattern-budget');
 const queries=history.rows.map(({count,query})=>({weight:count,query,
  messages:query.destinations.map(destination=>({destination,data:{provenance:destination.provenance}}))}));
 const heatmap=buildGeographyHeatmap({queries},{weighted:true,check});
 if(heatmap.state!=='ready')networkFail('network-history-heatmap-budget');
 const sources=new Set(),versions=new Set();let evidenceTruncated=false,privateAnswerQueries=0,inferredAnswerQueries=0,unknownVersionQueries=0;
 const add=(set,value)=>{
  if(typeof value!=='string'||!value.trim())return;
  if(set.size>=32&&!set.has(value)){evidenceTruncated=true;return;}set.add(value);
 };
 for(const {count,query}of history.rows){
  check();if(query.privateAnswers>0)privateAnswerQueries+=count;if(query.inferredAnswers>0)inferredAnswerQueries+=count;
  if(query.filtered)continue;
  let unknownVersion=false;
  for(const d of query.destinations){
   if(d.provenance!=='observed'||typeof d.geoSource!=='string'||!d.geoSource.trim()||!Number.isFinite(d.lat)||!Number.isFinite(d.lng)||Math.abs(d.lat)>90||Math.abs(d.lng)>180)continue;
   add(sources,d.geoSource);add(versions,d.geoVersion);
   if(typeof d.geoVersion!=='string'||!d.geoVersion.trim())unknownVersion=true;
  }
  if(unknownVersion)unknownVersionQueries+=count;
 }
 for(const n of [privateAnswerQueries,inferredAnswerQueries,unknownVersionQueries])if(!Number.isSafeInteger(n))networkFail('network-history-count-budget');
 const {rows,...coverage}=history;
 const result={...coverage,...heatmap,coverage:history.coverage,resolutionDegrees:1,
  privateAnswerQueries,inferredAnswerQueries,unknownVersionQueries,geoSources:[...sources].sort(),geoVersions:[...versions].sort(),evidenceTruncated,
  unavailableAssociations:['ips','clients','domains'],locationMeaning:'observed-GeoIP-cell-not-authoritative-server-location'};
 if(Buffer.byteLength(JSON.stringify(result))>256*1024)networkFail('network-history-output-budget');
 check();return result;
}
