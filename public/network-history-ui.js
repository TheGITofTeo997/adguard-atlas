import { normalizeGeographyFilters } from './geography-filters.js';
import { normalizeProviderGroups } from './network-intelligence.js';
import { renderNetworkRanking } from './network-intelligence-ui.js';
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function validateNetworkHistory(data){
 if(data?.state!=='ready'||data.aggregation!=='hourly-network-pattern'||data.projectionScope!=='network'||
  data.unit!=='distinct-query-network-hit'||data.upstreamComplete!==false||data.currentHourExcluded!==true||
  !['partial','gapped'].includes(data.coverage)||!['24h','7d'].includes(data.window)||
  !count(data.fromMs)||!count(data.toMs)||data.toMs>8.64e15||data.toMs-data.fromMs!==(data.window==='24h'?24:168)*3600000||
  !['eligibleQueries','matchedQueries','unknownAsnQueries','unknownOrganizationQueries','unmappedProviderQueries','unknownFilterQueries','skippedQueries','captureUncertaintyHours','privateAnswerQueries','inferredAnswerQueries'].every(k=>count(data[k]))||
  data.eligibleQueries>data.matchedQueries||data.unknownAsnQueries>data.eligibleQueries||data.unknownOrganizationQueries>data.eligibleQueries||
  data.unmappedProviderQueries>data.eligibleQueries||JSON.stringify(data.unavailableAssociations)!=='["ips","clients","domains"]')throw TypeError('Invalid network history');
 for(const field of ['asns','organizations','providers']){
  if(!Array.isArray(data[field])||data[field].length>128)throw TypeError('Invalid ranking');
  const keys=new Set();
  for(const row of data[field]){
   if(typeof row.key!=='string'||row.key.length>253||keys.has(row.key)||typeof row.label!=='string'||row.label.length>253||!count(row.hits)||row.hits>data.eligibleQueries)throw TypeError('Invalid row');
   keys.add(row.key);
   for(const k of ['countries','ips','clients','domains','names','asns','sources','versions','truncated']){
    if(!Array.isArray(row[k])||row[k].length>32||!row[k].every(v=>typeof v==='string'&&v.length<=253))throw TypeError('Invalid association');
   }
   if(row.ips.length||row.clients.length||row.domains.length)throw TypeError('Unexpected PII association');
  }
 }
 return data;
}
export function initNetworkHistory(getGroups=()=>[]){
 const panel=document.getElementById('network-history'),form=document.getElementById('network-history-form'),
  status=document.getElementById('network-history-status'),target=document.getElementById('network-history-results');
 if(!panel||!form||!status||!target)return ()=>{};
 let enabled=false,pending=false,lastRead=null,initialized=false;
 panel.addEventListener('toggle',()=>{
  if(panel.open&&!initialized){form.elements.groups.value=JSON.stringify(getGroups(),null,2);initialized=true;}
 });
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(!enabled||pending)return;
  if(lastRead!==null&&Date.now()-lastRead<60000){status.textContent='Wait at least 60 seconds between history reads.';return;}
  let body;
  try{
   const filters={};for(const key of ['country','asn','provider','status','recordType']){
    const value=form.elements[key].value.trim();if(value)filters[key]=key==='asn'?Number(value):value;
   }
   filters.excludeLocal=form.elements.excludeLocal.checked;
   const text=form.elements.groups.value||'[]';if(new TextEncoder().encode(text).length>16384)throw TypeError();
   body={window:form.elements.window.value,filters:normalizeGeographyFilters(filters),groups:normalizeProviderGroups(JSON.parse(text))};
  }catch{status.textContent='Invalid filters or provider groups. Use country codes, numeric ASNs and unique group assignments.';return;}
  pending=true;lastRead=Date.now();form.querySelector('button').disabled=true;target.replaceChildren();status.textContent='Reading network summaries…';
  try{
   const response=await fetch('/api/v1/geography/networks',{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body)});
   const data=await response.json();if(!enabled)return;
   if(!response.ok){
    status.textContent=response.status===422?'History exceeds its read or ranking budget. Try 24h. No partial ranking is shown.':
     response.status===429?'Wait at least 60 seconds between history reads.':
     'History unavailable ('+String(data.error||'request-failed').slice(0,80)+'). Storage pressure, collection backlog or an incomplete hour may defer this read.';
    return;
   }
   validateNetworkHistory(data);
   status.textContent=new Date(data.fromMs).toISOString()+' → '+new Date(data.toMs).toISOString()+' · coverage '+data.coverage+
    ' · '+data.eligibleQueries+' eligible queries · unknown ASN '+data.unknownAsnQueries+', unknown organization '+data.unknownOrganizationQueries+
    ', unassigned known ASN '+data.unmappedProviderQueries+', unknown filter evidence '+data.unknownFilterQueries+
    ', queries with private answers '+data.privateAnswerQueries+', with inferred answers '+data.inferredAnswerQueries+', skipped '+data.skippedQueries+', uncertain hours '+data.captureUncertaintyHours+'. Upstream completeness unknown. Categories may overlap. Empty results do not prove absence of DNS traffic.';
   renderNetworkRanking(target,data);
  }catch{if(enabled)status.textContent='Could not read validated network history. Try again later.';}
  finally{pending=false;form.querySelector('button').disabled=false;}
 });
 return available=>{enabled=Boolean(available);panel.hidden=!enabled;if(!enabled){panel.open=false;target.replaceChildren();status.textContent='';}};
}
