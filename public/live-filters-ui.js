import { normalizeGeographyFilters } from './geography-filters.js';
const KEY='atlas.live-filters.v1';

export function initLiveFilters(onChange=()=>{}, {onExport=()=>{},onInspect=()=>{}}={}){
  const panel=document.getElementById('live-filters'),form=document.getElementById('live-filter-form'),
    status=document.getElementById('live-filter-status');
  const scope=document.getElementById('live-view-scope');
  let enabled=false,seconds=60,filters={},validationError=false,feedback='';
  if(!panel||!form||!status)return {sync(){},get(){return null;},report(){}};
  try{
    const saved=JSON.parse(localStorage.getItem(KEY)||'null');
    if(saved){
      const {seconds:window,...input}=saved;
      filters=normalizeGeographyFilters(input);
      if(![10,30,60].includes(window))throw Error();
      seconds=window;
      for(const [key,value] of Object.entries({...filters,seconds}))if(form.elements[key])form.elements[key].value=value;
    }
  }catch{filters={};seconds=60;}
  const apply=()=>{
    try{
      const data=Object.fromEntries([...new FormData(form)].filter(([,v])=>String(v).trim()).map(([k,v])=>[k,String(v).trim()]));
      const window=Number(data.seconds);delete data.seconds;
      if(![10,30,60].includes(window))throw Error();
      if(data.asn)data.asn=Number(data.asn);
      const validated=normalizeGeographyFilters(data);
      filters=validated;seconds=window;validationError=false;feedback='';
      try{localStorage.setItem(KEY,JSON.stringify({...filters,seconds}));}catch{}
      onChange();
    }catch{validationError=true;status.textContent='Check the live filter values.';}
  };
  document.getElementById('live-export').addEventListener('click',()=>{if(enabled)onExport();});
  document.getElementById('live-inspect').addEventListener('click',()=>{if(enabled)onInspect();});
  document.addEventListener('atlas-live-country-filter',event=>{
    if(!enabled||typeof event.detail!=='string')return;
    try{const country=normalizeGeographyFilters({country:event.detail}).country;form.elements.country.value=country;apply();}catch{}
  });
  document.addEventListener('atlas-live-segment-filter',event=>{
    if(!enabled||form.elements.segment?.disabled||!event.detail||typeof event.detail!=='object')return;
    try{const values=normalizeGeographyFilters({segment:event.detail.segment,instance:event.detail.instance});for(const [key,value]of Object.entries(values))form.elements[key].value=value;apply();}catch{}
  });
  for(const [eventName,key] of [['atlas-live-domain-filter','domain']])document.addEventListener(eventName,event=>{
    if(!enabled||typeof event.detail!=='string'||!form.elements[key]||form.elements[key].disabled)return;
    try{const value=normalizeGeographyFilters({[key]:event.detail})[key];form.elements[key].value=value;apply();}catch{}
  });
  form.addEventListener('submit',event=>{event.preventDefault();apply();});
  form.addEventListener('reset',()=>{validationError=false;feedback='';filters={};seconds=60;try{localStorage.removeItem(KEY);}catch{}onChange();});
  return {
    sync(available){const changed=enabled!==Boolean(available);enabled=Boolean(available);panel.hidden=!enabled;if(scope)scope.hidden=!enabled;if(changed)onChange();},
    get(now=Date.now()){const selected={...filters};if(form.elements.segment?.disabled)delete selected.segment;if(form.elements.instance?.disabled)delete selected.instance;return enabled?{...selected,fromMs:Math.max(0,now-seconds*1000+1),toMs:now+1}:null;},
    error(message){feedback=message;status.textContent=message;},
    report(snapshot){if(enabled){if(scope)scope.textContent='Live counters, log and top lists · last '+seconds+' s · retained queries · partial coverage';status.textContent=(feedback?feedback+' ':'')+(validationError?'Check the live filter values. Previous filters remain applied. ':'')+'Last '+seconds+' s · '+snapshot.queries.length+' retained queries. Coverage partial. Unknown '+snapshot.unknown+
      ', pending '+snapshot.pending+', incomplete '+snapshot.incomplete+', omitted '+snapshot.omitted+', evicted '+snapshot.evicted+'. Map arcs use the animation lifetime.';}}
  };
}
