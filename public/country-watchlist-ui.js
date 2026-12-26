import { CountryWatchlist, normalizeCountryWatchlist } from './country-watchlist.js';
const KEY='atlas.country-watchlist.v1';
const names=new Intl.DisplayNames('en',{type:'region'});
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function initCountryWatchlist(){
 const panel=document.getElementById('country-watchlist'),form=document.getElementById('country-watchlist-form'),
 input=document.getElementById('watched-countries'),notices=document.getElementById('watchlist-notices-enabled'),
 target=document.getElementById('watchlist-results'),status=document.getElementById('watchlist-status'),log=document.getElementById('watchlist-notices');
 let enabled=false,snapshot={queries:[]},identities={queries:[]},signature=null;
 const model=new CountryWatchlist();
 if(!panel||!form||!input||!notices||!target||!status||!log)return {sync(){},update(){},contextChanged(){},countries(){return [];}};
 try{const saved=localStorage.getItem(KEY);if(saved&&saved.length<=1024)model.configure(normalizeCountryWatchlist(JSON.parse(saved)));}catch{}
 input.value=model.codes.join(', ');
 function render(result){
  panel.querySelector(':scope > summary').textContent='Country watchlist'+(result.notices.length?' · '+result.notices.length+' notices':'');
  if(!panel.open)return;
  const next=JSON.stringify(result);if(next===signature)return;signature=next;target.replaceChildren();log.replaceChildren();
  for(const row of result.rows){
   const item=document.createElement('p'),button=node('button',names.of(row.code)+' ('+row.code+') · '+row.hits+' live hits');
   button.type='button';button.className='link';
   button.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('atlas-live-country-filter',{detail:row.code})));
   item.append(button);target.append(item);
  }
  if(!result.rows.length)target.append(node('p','No watched territories configured.'));
  for(const notice of result.notices.slice().reverse())log.append(node('p',new Date(notice.at).toISOString()+' · observed live contact with '+names.of(notice.code)+' ('+notice.code+')'));
  status.textContent='Coverage partial · unknown or incomplete geography for '+result.unknownQueries+' retained queries. Notices omitted from this session log: '+result.omittedNotices+'.';
 }
 form.addEventListener('submit',event=>{
  event.preventDefault();
  try{
   const codes=normalizeCountryWatchlist(input.value.split(/[,\s]+/).filter(Boolean));
   localStorage.setItem(KEY,JSON.stringify(codes));model.configure(codes,notices.checked,identities);signature=null;
   input.value=codes.join(', ');render(model.update(snapshot));
  }catch{status.textContent='Use up to 64 recognized two-letter territory codes. Previous watchlist remains applied.';}
 });
 form.addEventListener('reset',()=>{
  try{localStorage.removeItem(KEY);model.configure([],false,snapshot);model.clearNotices();signature=null;setTimeout(()=>{input.value='';notices.checked=false;render(model.update(snapshot));},0);}catch{status.textContent='Browser storage unavailable.';}
 });
 document.getElementById('watchlist-clear-notices').addEventListener('click',()=>{model.clearNotices();signature=null;render(model.update(snapshot));});
 panel.addEventListener('toggle',()=>{if(panel.open)render(model.update(snapshot));});
 return {sync(available){enabled=Boolean(available);panel.hidden=!enabled;if(!enabled){snapshot={queries:[]};model.seed(snapshot);model.noticesEnabled=false;notices.checked=false;model.clearNotices();signature=null;panel.open=false;target.replaceChildren();log.replaceChildren();status.textContent='';}},
 update(value,{allIds}={}){if(!enabled)return;snapshot=value;identities=allIds?{queries:[...allIds].map(id=>({id}))}:value;if(!panel.open&&!model.noticesEnabled)return;render(model.update(snapshot));},
 contextChanged(value=identities){model.seed(value);},countries(){return [...model.codes];}};
}
