import { normalizeGeographyFilters } from './geography-filters.js';

const ENDPOINT='/api/v1/geography/detail';
const count=n=>Number.isSafeInteger(n)&&n>=0;
const names=new Intl.DisplayNames('en',{type:'region'});
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
const reasons={
  'detail-pressure':'Collection is catching up or storage is under pressure. Try later.',
  'detail-rate-limit':'Wait at least one minute between detail requests.',
  'detail-busy':'Another detail request is running.',
  'detail-event-budget':'Too many queries. Select 10 seconds or a quieter interval.',
  'detail-time-budget':'The detail could not finish within its time budget.',
  'invalid-detail-filter':'Check the filter values.',
  'unsupported-segment':'Segment filters are not available yet.'
};
function validate(data){
  if (!data || !count(data.fromMs)||!count(data.toMs)||data.toMs<=data.fromMs||data.toMs>8640000000000000||
      !['unknown','gapped'].includes(data.coverage)||data.recordsComplete!==true||data.upstreamComplete!==false) throw Error();
  for(const key of ['matchedQueries','countryHits','denominatorCountryHits','eligibleQueries','locatedQueries','unknownQueries','pendingQueries','blockedQueries'])if(!count(data[key]))throw Error();
  for(const key of ['countries','asns','providers','clients','domains']){
    if(!Array.isArray(data[key])||data[key].length>20)throw Error();
    for(const row of data[key])if(!count(row.hits)||!['string','number'].includes(typeof row.value))throw Error();
  }
  if(!Array.isArray(data.log)||data.log.length>50)throw Error();
  for(const row of data.log)if(typeof row.domain!=='string'||typeof row.client!=='string'||!count(row.timestampMs))throw Error();
  return data;
}
function render(target,data){
  target.replaceChildren(
    node('p',new Date(data.fromMs).toISOString()+' — '+new Date(data.toMs).toISOString()+' (end excluded)'),
    node('p',data.matchedQueries+' matching queries · '+data.countryHits+' country hits'),
    node('p','Located '+data.locatedQueries+' / '+data.eligibleQueries+' eligible queries before destination filters. Unknown or incomplete '+data.unknownQueries+'.'),
    node('p','Filter evidence unavailable for '+(data.filterUnknownQueries ?? 0)+' queries.'),
    node('p','Coverage '+data.coverage+'. Pending '+data.pendingQueries+', blocked '+data.blockedQueries+'. Categories may overlap. Trend unavailable because upstream coverage is unverified.')
  );
  for(const key of ['countries','asns','providers','clients','domains']){
    const section=document.createElement('details');
    section.append(node('summary',key[0].toUpperCase()+key.slice(1)+(data.rankingTruncated?.[key]?' (top 20)':'')));
    const list=document.createElement('ol');
    for(const row of data[key]){
      let label=String(row.value);
      if(key==='countries'&&/^[A-Z]{2}$/.test(label)) label=names.of(label)+' ('+label+')';
      list.append(node('li',label+' · '+row.hits+' hits'));
    }
    section.append(list);target.append(section);
  }
  const log=document.createElement('details');
  log.append(node('summary','Filtered log'+(data.logTruncated?' (first 50)':'')));
  for(const row of data.log)log.append(node('p',new Date(row.timestampMs).toISOString()+' · '+row.domain+' · '+row.client));
  target.append(log);
}
export function initCountryInspector(){
  const panel=document.getElementById('country-inspector');
  if(!panel)return ()=>{};
  const form=document.getElementById('inspector-form'),status=document.getElementById('inspector-status'),
    target=document.getElementById('inspector-results'),submit=form.querySelector('button[type=submit]');
  let enabled=false,pending=false,last=-Infinity,generation=0,controller,copiedInterval=null,copiedExcludeLocal=null;
  const clear=()=>{generation++;controller?.abort();target.replaceChildren();status.textContent='Filters changed. Apply to load a new interval.';};
  form.addEventListener('input',clear);
  form.addEventListener('reset',()=>{copiedInterval=null;copiedExcludeLocal=null;clear();});
  form.elements.seconds.addEventListener('change',()=>{copiedInterval=null;});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!enabled||pending)return;
    if(performance.now()-last<60000){status.textContent=reasons['detail-rate-limit'];return;}
    const params=new URLSearchParams();
    for(const [key,value] of new FormData(form)){
      if(key==='seconds'&&copiedInterval)continue;
      if(String(value).trim())params.set(key,String(value).trim());
    }
    if(copiedInterval)for(const [key,value] of Object.entries(copiedInterval))params.set(key,String(value));
    if(copiedExcludeLocal!==null)params.set('excludeLocal',String(copiedExcludeLocal));
    const current=++generation;
    pending=true;last=performance.now();submit.disabled=true;
    controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),6000);
    target.replaceChildren();status.textContent='Loading detail…';
    try{
      const response=await fetch(ENDPOINT+'?'+params,{credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{Accept:'application/json'},signal:controller.signal});
      if([401,403,404].includes(response.status)){enabled=false;panel.hidden=true;target.replaceChildren();return;}
      const data=await response.json();
      if(current!==generation||!enabled)return;
      if(!response.ok){status.textContent=reasons[data.error]??'Detail unavailable within the collection budget. Try later.';return;}
      render(target,validate(data));status.textContent=data.matchedQueries?'':'No matching records. This does not prove that no DNS traffic occurred.';
    }catch{if(current===generation&&enabled)status.textContent='Detail unavailable. Try again in a minute.';}
    finally{clearTimeout(timeout);pending=false;submit.disabled=false;}
  });
  document.addEventListener('atlas-inspect-filters',event=>{
    if(!enabled)return;
    try{
      const filters=normalizeGeographyFilters(event.detail);
      if(filters.fromMs===undefined||filters.toMs===undefined||filters.toMs-filters.fromMs>60000)throw Error();
      for(const field of ['country','client','domain','recordType','status','asn','provider'])form.elements[field].value=filters[field]??'';
      copiedInterval={fromMs:filters.fromMs,toMs:filters.toMs};copiedExcludeLocal=filters.excludeLocal??null;
      let option=form.elements.seconds.querySelector('[value=fixed]');
      if(!option){option=new Option('Copied live interval (fixed)','fixed');form.elements.seconds.append(option);}
      form.elements.seconds.value='fixed';clear();panel.open=true;panel.scrollIntoView({block:'nearest'});
      status.textContent='Copied '+new Date(filters.fromMs).toISOString()+' — '+new Date(filters.toMs).toISOString()+'. '+(copiedExcludeLocal?'Local domains excluded. ':'')+'Apply to read the ledger. Coverage can differ from the retained browser data.';
    }catch{status.textContent='The live filter context cannot be used for detail.';}
  });
  document.addEventListener('atlas-inspect-ranking-country',event=>{
    if(!enabled)return;
    try{
      const {country,fromMs,toMs,window}=event.detail??{};
      normalizeGeographyFilters({country,fromMs,toMs});
      if(!['24h','7d'].includes(window)||toMs-fromMs!==(window==='24h'?24:168)*3600000)throw Error();
      for(const field of ['client','domain','recordType','status','asn','provider'])form.elements[field].value='';
      form.elements.country.value=country;form.elements.seconds.value='30';copiedInterval=null;copiedExcludeLocal=null;
      clear();panel.open=true;panel.scrollIntoView({block:'nearest'});
      status.textContent='Country selected from the '+window+' observed ranking. Detail will use the latest 30 seconds; the historical ranking interval is not queried. Apply to read the ledger.';
    }catch{status.textContent='The ranking country context is unavailable.';}
  });
  document.addEventListener('atlas-inspect-country',event=>{
    if(!enabled||!/^[A-Z]{2}$/.test(event.detail))return;
    form.elements.country.value=event.detail;clear();panel.open=true;panel.scrollIntoView({block:'nearest'});
  });
  return available=>{
    enabled=Boolean(available);panel.hidden=!enabled;
    if(!enabled){generation++;controller?.abort();panel.open=false;target.replaceChildren();status.textContent='';}
  };
}
