import { buildNetworkIntelligence, normalizeProviderGroups } from './network-intelligence.js';
const KEY='atlas.provider-groups.v1';
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function initNetworkIntelligence(){
 const panel=document.getElementById('network-intelligence'),target=document.getElementById('network-results'),
 status=document.getElementById('network-status'),form=document.getElementById('provider-group-form'),
 configStatus=document.getElementById('provider-config-status'),input=document.getElementById('provider-groups');
 let enabled=false,snapshot=null,signature=null,groups=[];
 if(!panel||!target||!status||!form||!input)return {sync(){},update(){},groups(){return [];}};
 function parse(text){
  if(new TextEncoder().encode(text).length>16384)throw Error();
  return normalizeProviderGroups(JSON.parse(text));
 }
 try{const saved=localStorage.getItem(KEY);if(saved)groups=parse(saved);}catch{}
 input.value=JSON.stringify(groups,null,2);
 function render(){
  if(!enabled||!panel.open||!snapshot)return;
  const result=buildNetworkIntelligence(snapshot,{groups});
  const next=JSON.stringify(result);if(next===signature)return;signature=next;target.replaceChildren();
  if(result.state!=='ready'){status.textContent='Network ranking exceeds its row budget. Narrow the live filters.';return;}
  status.textContent=result.eligibleQueries+' eligible queries · unknown ASN for '+result.unknownAsnQueries+
    ', unknown organization for '+result.unknownOrganizationQueries+', unassigned known ASN for '+result.unmappedProviderQueries+'. Coverage partial. Categories may overlap.';
  renderNetworkRanking(target,result);
 }
 form.addEventListener('submit',event=>{
  event.preventDefault();
  try{
   const next=parse(input.value);localStorage.setItem(KEY,JSON.stringify(next));groups=next;signature=null;render();
   configStatus.textContent='Provider groups saved in this browser.';
  }catch{configStatus.textContent='Invalid configuration or browser storage unavailable. Use up to 32 groups with distinct IDs, assigning each ASN once.';}
 });
 form.addEventListener('reset',()=>{
  try{localStorage.removeItem(KEY);groups=[];signature=null;setTimeout(()=>{input.value='[]';render();},0);configStatus.textContent='Provider groups cleared.';}
  catch{configStatus.textContent='Browser storage unavailable.';}
 });
 panel.addEventListener('toggle',()=>{if(panel.open)render();});
 return {sync(available){enabled=Boolean(available);panel.hidden=!enabled;if(!enabled){snapshot=null;signature=null;panel.open=false;target.replaceChildren();status.textContent='';}else render();},
  update(value){snapshot=value;render();},groups(){return groups.map(group=>({...group,asns:[...group.asns]}));}};
}

export function renderNetworkRanking(target,result){
  for(const [field,label] of [['asns','Observed ASN'],['organizations','Observed organizations'],['providers','Configured provider groups']]){
   const section=document.createElement('section'),rows=result[field],total=rows.reduce((sum,row)=>sum+row.hits,0);
   section.append(node('h3',label),node('p',total+' query-network hits · '+rows.length+' groups'+(rows.length>20?' · showing top 20':'')));
   if(!rows.length)section.append(node('p','No sourced observations or configured assignments.'));
   for(const row of rows.slice(0,20)){
    const details=document.createElement('details');details.append(node('summary',row.label+' · '+row.hits+' hits'));
    for(const key of ['names','asns','countries','ips','clients','domains','sources','versions']){
     if(result.unavailableAssociations?.includes(key))continue;
     details.append(node('p',key+' · '+(row[key].length?row[key].join(', '):'Unknown')+(row.truncated.includes(key)?' (first 32 distinct values)':'')));
    }
    section.append(details);
   }
   target.append(section);
  }
}
