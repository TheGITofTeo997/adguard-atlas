import { normalizeGeographyFilters } from './geography-filters.js';
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function validateHistoricalHeatmap(data){
 if(data?.state!=='ready'||data.aggregation!=='hourly-network-pattern'||data.projectionScope!=='network'||data.resolutionDegrees!==1||
  data.unit!=='observed-query-location-cell-hit'||data.upstreamComplete!==false||data.currentHourExcluded!==true||
  !['partial','gapped'].includes(data.coverage)||!['24h','7d'].includes(data.window)||
  !count(data.fromMs)||!count(data.toMs)||data.toMs>8.64e15||data.toMs-data.fromMs!==(data.window==='24h'?24:168)*3600000||data.fromMs%3600000||data.toMs%3600000||
  !['hits','maxHits','eligibleQueries','locatedQueries','unknownQueries','matchedQueries','unknownFilterQueries','skippedQueries','captureUncertaintyHours','privateAnswerQueries','inferredAnswerQueries','unknownVersionQueries'].every(k=>count(data[k]))||
  data.eligibleQueries>data.matchedQueries||data.locatedQueries>data.eligibleQueries||data.unknownQueries>data.eligibleQueries||data.unknownVersionQueries>data.locatedQueries||
  data.data?.type!=='FeatureCollection'||!Array.isArray(data.data.features)||data.data.features.length>512||
  ('rows'in data)||JSON.stringify(data.unavailableAssociations)!=='["ips","clients","domains"]'||
  typeof data.evidenceTruncated!=='boolean'||data.locationMeaning!=='observed-GeoIP-cell-not-authoritative-server-location')throw TypeError('Invalid historical heatmap');
 for(const field of ['geoSources','geoVersions'])if(!Array.isArray(data[field])||data[field].length>32||!data[field].every(v=>typeof v==='string'&&v.length<=128))throw TypeError('Invalid heatmap evidence');
 const cells=new Set();let sum=0,max=0;
 for(const f of data.data.features){
  const c=f?.geometry?.coordinates,h=f?.properties?.hits;
  if(f?.type!=='Feature'||Object.keys(f).length!==3||Object.keys(f.properties??{}).length!==1||Object.keys(f.geometry??{}).length!==2||f.geometry?.type!=='Point'||!Array.isArray(c)||c.length!==2||!c.every(Number.isFinite)||
   Math.abs(c[0])>179.5||Math.abs(c[1])>89.5||!c.every(n=>Number.isInteger(n-.5))||!count(h)||h<1||h>data.eligibleQueries||cells.has(c.join(',')))throw TypeError('Invalid heatmap cell');
  cells.add(c.join(','));sum+=h;max=Math.max(max,h);
 }
 if(!Number.isSafeInteger(sum)||sum!==data.hits||max!==data.maxHits||data.locatedQueries>sum||
  (sum===0)!==(data.locatedQueries===0))throw TypeError('Invalid heatmap totals');
 const filters=normalizeGeographyFilters(data.filters);
 if(!filters.instance||filters.fromMs!==data.fromMs||filters.toMs!==data.toMs||['client','domain','segment'].some(k=>k in filters))throw TypeError('Invalid historical scope');
 return data;
}
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function initHistoricalHeatmap({onShow=()=>{},onClear=()=>{},canShow=()=>true}={}){
 const panel=document.getElementById('historical-heatmap'),form=document.getElementById('historical-heatmap-form'),
  target=document.getElementById('historical-heatmap-results'),status=document.getElementById('historical-heatmap-status'),
  show=document.getElementById('historical-heatmap-show'),clear=document.getElementById('historical-heatmap-clear');
 let enabled=false,pending=false,lastRead=null,result=null,selected=false;
 if(!panel||!form||!target||!status||!show||!clear)return {sync(){},clearSelection(){}};
 function deselect(){selected=false;clear.hidden=true;}
 function remove(){if(selected)onClear();deselect();result=null;show.hidden=true;}
 show.addEventListener('click',()=>{if(!enabled||!result||!canShow())return;onShow(result);selected=true;clear.hidden=false;});
 clear.addEventListener('click',()=>{onClear();deselect();});
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(!enabled||pending)return;
  if(lastRead!==null&&Date.now()-lastRead<60000){status.textContent='Wait at least 60 seconds between history reads.';return;}
  let body;
  try{
   const filters={};for(const key of ['country','asn','provider','status','recordType']){
    const value=form.elements[key].value.trim();if(value)filters[key]=key==='asn'?Number(value):value;
   }
   filters.excludeLocal=form.elements.excludeLocal.checked;
   body={view:'heatmap',window:form.elements.window.value,filters:normalizeGeographyFilters(filters)};
  }catch{status.textContent='Invalid heatmap filters. Use country codes, numeric ASNs and exact organization names.';return;}
  pending=true;lastRead=Date.now();form.querySelector('button').disabled=true;remove();target.replaceChildren();status.textContent='Reading historical cells…';
  try{
   const response=await fetch('/api/v1/geography/networks',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body)});
   const data=await response.json();if(!enabled)return;
   if(!response.ok){status.textContent=response.status===422?'Heatmap exceeds its cell, read or response budget. Try 24h. No partial layer is shown.':
    response.status===429?'Wait at least 60 seconds between history reads. The limit is shared with historical ASN/provider rankings.':
    'Heatmap unavailable ('+String(data.error||'request-failed').slice(0,80)+'). Storage pressure, collection backlog or an incomplete hour may defer this read.';return;}
   result=validateHistoricalHeatmap(data);
   status.textContent=new Date(data.fromMs).toISOString()+' → '+new Date(data.toMs).toISOString()+' · coverage '+data.coverage+
    ' · '+data.hits+' query-location cell hits · '+data.data.features.length+' one-degree cells · max '+data.maxHits+' hits/cell. Located '+data.locatedQueries+'/'+data.eligibleQueries+
    ', unknown or incomplete '+data.unknownQueries+', unknown filter evidence '+data.unknownFilterQueries+', skipped '+data.skippedQueries+', uncertain hours '+data.captureUncertaintyHours+
    ', private answer queries '+data.privateAnswerQueries+', inferred answer queries '+data.inferredAnswerQueries+'. Upstream completeness unknown. Empty cells do not prove absence of DNS traffic.';
   target.append(node('p','Applied filters: '+JSON.stringify(data.filters)),node('p','GeoIP sources: '+(data.geoSources.join(', ')||'Unknown')+' · versions: '+(data.geoVersions.join(', ')||'Unknown')+
    ' · unknown version for '+data.unknownVersionQueries+' located queries'+(data.evidenceTruncated?' · evidence lists truncated to 32':'')));
   const table=node('table','');table.className='history-table';table.append(node('caption','Highest-hit cells (up to 20 of '+data.data.features.length+'); coordinates are approximate GeoIP cell centers'));
   const head=node('tr','');for(const text of ['Longitude, latitude','Cell hits'])head.append(node('th',text));table.append(head);
   for(const f of [...data.data.features].sort((a,b)=>b.properties.hits-a.properties.hits).slice(0,20)){
    const row=node('tr','');row.append(node('td',f.geometry.coordinates.join(', ')),node('td',String(f.properties.hits)));table.append(row);
   }
   target.append(table);show.hidden=!canShow();
  }catch{result=null;if(enabled)status.textContent='Could not read validated historical cells. Try again later.';}
  finally{pending=false;form.querySelector('button').disabled=false;}
 });
 return {clearSelection:deselect,sync(available){enabled=Boolean(available);panel.hidden=!enabled;if(!enabled){remove();panel.open=false;target.replaceChildren();status.textContent='';}}};
}
