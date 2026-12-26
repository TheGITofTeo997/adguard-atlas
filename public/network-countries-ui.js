import { regionForTerritory } from './territory-regions.js';
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function validateNetworkCountries(data,window){
 if(!['24h','7d'].includes(window)||data?.window!==window||data.unit!=='observed-country-hit'||data.aggregation!=='hourly-network-pattern'||
  data.projectionScope!=='network'||data.upstreamComplete!==false||data.currentHourExcluded!==true||data.pendingQueries!==null||typeof data.evidenceTruncated!=='boolean'||
  !Array.isArray(data.rows)||data.rows.length>20)throw TypeError('Invalid observed country ranking');
 const size=(window==='24h'?24:168)*3600000;
 function period(p){
  if(!p||!count(p.fromMs)||!count(p.toMs)||p.toMs>8.64e15||p.toMs-p.fromMs!==size||p.fromMs%3600000||p.toMs%3600000||
   !['matchedQueries','blockedQueries','eligibleQueries','locatedQueries','unlocatedQueries','partialLocationQueries','countryHits','distinctCountries','localDomainQueries','unknownGeoVersionQueries','privateAnswerQueries','inferredAnswerQueries','nxdomainQueries','unknownFilterQueries','skippedQueries','recordedHours','captureUncertaintyHours'].every(k=>count(p[k]))||
   p.blockedQueries+p.eligibleQueries!==p.matchedQueries||p.locatedQueries+p.unlocatedQueries!==p.eligibleQueries||p.partialLocationQueries>p.locatedQueries||p.countryHits<p.locatedQueries||
   p.distinctCountries>257||p.distinctCountries>p.countryHits||(p.countryHits===0)!==(p.distinctCountries===0)||p.unknownGeoVersionQueries>p.locatedQueries||
   ['privateAnswerQueries','inferredAnswerQueries','nxdomainQueries','localDomainQueries'].some(k=>p[k]>p.matchedQueries)||p.recordedHours>size/3600000||p.captureUncertaintyHours>size/3600000||p.coverage!==(p.captureUncertaintyHours?'gapped':'partial')||
   p.unknownRate!==(p.eligibleQueries?p.unlocatedQueries/p.eligibleQueries:null))throw TypeError('Invalid country coverage');
 }
 period(data.current);
 if(data.previous){period(data.previous);if(data.previous.toMs!==data.current.fromMs||data.previousUnavailableReason!==null)throw TypeError('Invalid comparison');}
 else if(!['no-captured-hours','outside-network-retention'].includes(data.previousUnavailableReason))throw TypeError('Invalid comparison reason');
 for(const field of ['geoSources','geoVersions'])if(!Array.isArray(data[field])||data[field].length>32||!data[field].every(s=>typeof s==='string'&&s.length<=128))throw TypeError('Invalid evidence');
 const codes=new Set();let sum=0,last=null;
 for(const row of data.rows){
  if(!regionForTerritory(row.code)||!/^[A-Z]{2}$/.test(row.code)||codes.has(row.code)||!count(row.currentHits)||!row.currentHits||row.currentHits>data.current.countryHits||
   row.currentShare!==row.currentHits/data.current.countryHits||last&&(row.currentHits>last.currentHits||row.currentHits===last.currentHits&&row.code<last.code))throw TypeError('Invalid country row');
  if(data.previous){if(!count(row.previousHits)||row.previousHits>data.previous.countryHits||row.previousShare!==(data.previous.countryHits?row.previousHits/data.previous.countryHits:null)||row.deltaHits!==row.currentHits-row.previousHits)throw TypeError('Invalid previous row');}
  else if(row.previousHits!==null||row.previousShare!==null||row.deltaHits!==null)throw TypeError('Invented previous row');
  codes.add(row.code);sum+=row.currentHits;last=row;
 }
 if(data.current.distinctCountries<data.rows.length||sum>data.current.countryHits||data.current.distinctCountries<=20&&sum!==data.current.countryHits)throw TypeError('Invalid country denominator');
 return data;
}
const names=new Intl.DisplayNames('en',{type:'region'}),percent=new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:1});
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function renderNetworkCountries(target,response,window){
 const data=validateNetworkCountries(response,window),c=data.current;
 target.replaceChildren(node('p',new Date(c.fromMs).toISOString()+' → '+new Date(c.toMs).toISOString()+' UTC (end excluded)'),
  node('p',c.countryHits+' observed country hits · '+c.distinctCountries+' distinct territories · unknown rate '+(c.unknownRate===null?'unavailable':percent.format(c.unknownRate))),
  node('p','Located '+c.locatedQueries+'/'+c.eligibleQueries+' captured unblocked queries. Unlocated '+c.unlocatedQueries+', partially located '+c.partialLocationQueries+', blocked '+c.blockedQueries+', NXDOMAIN '+c.nxdomainQueries+', local domains '+c.localDomainQueries+', unknown dataset version '+c.unknownGeoVersionQueries+', private answers '+c.privateAnswerQueries+', inferred answers '+c.inferredAnswerQueries+'. Categories overlap.'),
  node('p','Coverage '+c.coverage+' · '+c.recordedHours+' recorded hour snapshots, '+c.captureUncertaintyHours+' uncertain hours, '+c.skippedQueries+' skipped observations. Unknown filter evidence for '+c.unknownFilterQueries+' queries. Pending raw queries unavailable. Upstream completeness unknown; zero captured hits does not prove no traffic.'),
  node('p','Country shares use all located country hits, including rows outside the top 20. A query can hit multiple territories. Source: optional observed network capture; independent of legacy rollups and live filters.'));
 const comparison=data.previous?'Previous period: '+data.previous.countryHits+' country hits · '+data.previous.recordedHours+' recorded hours · coverage '+data.previous.coverage+'. Changes compare captured counts, not proven network-wide activity.':
  'Previous period unavailable: '+(data.previousUnavailableReason==='outside-network-retention'?'outside the seven-day network retention.':'no captured hour snapshots.');
 target.append(node('p',comparison),node('p','GeoIP sources: '+(data.geoSources.join(', ')||'Unknown')+' · versions: '+(data.geoVersions.join(', ')||'Unknown')+(data.evidenceTruncated?' (evidence lists truncated)':'')));
 const list=node('ol','');list.className='country-ranks';
 for(const row of data.rows){
  const item=node('li',''),inspectable=document.getElementById('country-inspector')?.hidden===false;
  const label=(names.of(row.code)||row.code)+' ('+row.code+')',link=node(inspectable?'button':'strong',label);
  if(inspectable){link.type='button';link.className='link';link.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('atlas-inspect-ranking-country',{detail:{country:row.code,fromMs:c.fromMs,toMs:c.toMs,window}})));}
  item.append(link,node('p',row.currentHits+' hits · '+percent.format(row.currentShare)+(row.deltaHits===null?' · previous unavailable':' · change '+(row.deltaHits>0?'+':'')+row.deltaHits+' hits')));list.append(item);
 }
 target.append(list);if(!data.rows.length)target.append(node('p','No located country hits captured. Check coverage and collection status.'));
}
export function initNetworkCountries(){
 const panel=document.getElementById('country-analytics'),choice=document.getElementById('country-observed-source'),control=document.getElementById('country-source-control'),
  windowSelect=document.getElementById('country-window'),button=document.getElementById('country-observed-read'),status=document.getElementById('country-observed-status'),target=document.getElementById('country-observed-results');
 if(!choice||!control||!button||!target)return ()=>{};
 let enabled=false,pending=false,lastRead=null,generation=0;
 function display(){
  const observed=enabled&&choice.checked;
  for(const id of ['country-analytics-results','country-analytics-status','country-refresh'])document.getElementById(id).hidden=observed;
  for(const el of [button,status,target])el.hidden=!observed;
 }
 function invalidate(){generation++;target.replaceChildren();status.textContent='Read observed countries to load the selected closed-hour interval.';}
 choice.addEventListener('change',()=>{invalidate();display();if(!choice.checked)panel.dispatchEvent(new Event('toggle'));});
 windowSelect.addEventListener('change',()=>{if(choice.checked)invalidate();});
 button.addEventListener('click',async()=>{
  if(!enabled||!choice.checked||pending)return;
  if(lastRead!==null&&Date.now()-lastRead<60000){status.textContent='Wait at least 60 seconds between network analytics reads.';return;}
  pending=true;lastRead=Date.now();button.disabled=true;const current=++generation,window=windowSelect.value;
  target.replaceChildren();status.textContent='Reading observed country patterns…';
  try{
   const response=await fetch('/api/v1/geography/networks',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json'},
    body:JSON.stringify({view:'countries',window}),signal:AbortSignal.timeout(6000)}),data=await response.json();
   if(current!==generation||!enabled||!choice.checked)return;
   if(!response.ok){status.textContent=response.status===429?'Wait at least 60 seconds. Country, ASN/provider and heatmap reads share one limit.':
    'Observed ranking unavailable ('+String(data.error||'request-failed').slice(0,80)+'). No partial ranking is shown.';return;}
   renderNetworkCountries(target,data,window);status.textContent='';
  }catch{if(current===generation&&enabled)status.textContent='Could not read validated observed countries. Try again later.';}
  finally{pending=false;button.disabled=false;}
 });
 return available=>{enabled=Boolean(available);control.hidden=!enabled;if(!enabled){choice.checked=false;invalidate();}display();};
}
