const ENDPOINT='/api/v1/geography/first-seen';
const names=new Intl.DisplayNames('en',{type:'region'});
const validTime=n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000;
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function initCountryFirstSeen(){
 const panel=document.getElementById('country-first-seen'),target=document.getElementById('first-seen-results'),
 status=document.getElementById('first-seen-status'),button=document.getElementById('first-seen-refresh');
 if(!panel||!target||!status||!button)return ()=>{};
 let enabled=false,pending=false,last=-Infinity,generation=0;
 async function load(){
  if(!enabled||!panel.open||pending)return;
  if(performance.now()-last<60000){status.textContent='Wait one minute between refreshes.';return;}
  last=performance.now();pending=true;button.disabled=true;const current=generation;
  status.textContent='Loading observed country history…';
  try{
   const response=await fetch(ENDPOINT,{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(6000)});
   if(!enabled||current!==generation)return;
   if([401,403,404].includes(response.status)){enabled=false;panel.hidden=true;panel.open=false;target.replaceChildren();return;}
   if(!response.ok)throw Error();
   const data=await response.json();
   if(!enabled||current!==generation)return;
   if(!validTime(data.observingSince)||data.coverage!=='partial'||data.upstreamComplete!==false||!Array.isArray(data.rows)||data.rows.length>257)throw Error();
   const seen=new Set(),list=document.createElement('ol');
   for(const row of data.rows){
    if(!/^[A-Z]{2}$/.test(row.code)||seen.has(row.code)||!validTime(row.firstMs)||!validTime(row.lastMs)||row.lastMs<row.firstMs||
      (row.newLiveAt!==null&&(!validTime(row.newLiveAt)||row.newLiveAt<row.firstMs||row.newLiveAt>row.lastMs)))throw Error();
    seen.add(row.code);
    const fresh=row.newLiveAt!==null&&row.newLiveAt>=Date.now()-86400000&&row.newLiveAt<=Date.now();
    const item=node('li',names.of(row.code)+' ('+row.code+') · first '+new Date(row.firstMs).toISOString()+' · last '+new Date(row.lastMs).toISOString()+(fresh?' · first live observation in available history (last 24h)':''));
    list.append(item);
   }
   target.replaceChildren(node('p','Registry enabled since '+new Date(data.observingSince).toISOString()),list);
   status.textContent=(data.durable?'Saved registry.':'Includes observations not yet saved.')+(data.storageErrorSinceStart?' Storage errors since restart.':'');
   if(data.skippedSinceStart)status.textContent+=' Skipped observations since restart: '+data.skippedSinceStart+'.';
   if(!data.rows.length)status.textContent+=' No observed territories available. This does not prove no traffic.';
  }catch{if(enabled&&current===generation)status.textContent='Could not refresh country history. Previous results may be stale.';}
  finally{pending=false;button.disabled=false;}
 }
 panel.addEventListener('toggle',()=>{if(panel.open)void load();});
 button.addEventListener('click',()=>void load());
 return available=>{enabled=Boolean(available);panel.hidden=!enabled;if(!enabled){generation++;panel.open=false;target.replaceChildren();status.textContent='';}else if(panel.open)void load();};
}
