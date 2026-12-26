const find=id=>document.getElementById('behavior-'+id);
const node=(tag,text,cls='')=>{
 const n=document.createElement(tag);
 n.textContent=text;
 n.className=cls;
 return n;
};
const valid=n=>Number.isSafeInteger(n)&&n>=0;
const time=n=>valid(n)&&n<8.64e15;
const share=n=>Number.isFinite(n)&&n>=0&&n<=1;
const percent=n=>(100*n).toFixed(1)+'%';
const check=ok=>{if(!ok)throw Error('invalid-profile');};
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const when=n=>new Date(n).toISOString().slice(0,16).replace('T',' ')+' UTC';

function evidence(data){
 check(data.version===1&&typeof data.registered==='boolean'&&typeof data.degraded==='boolean'
  &&data.completeTraffic===false&&valid(data.slot)&&data.slot<48
  &&(data.registered?revision(data.revision)&&time(data.sinceMs):data.revision===null&&data.sinceMs===null)
  &&(data.lastMs===null||data.registered&&time(data.lastMs)&&data.lastMs>=data.sinceMs));
 const e=data.evidence,mature=data.state==='observed';
 if(e===null){
  check(data.state===(data.registered?'learning':'unselected'));
  return [];
 }
 check(data.registered&&['learning','observed'].includes(data.state)&&time(e.fromMs)&&time(e.toMs)
  &&e.fromMs>=data.sinceMs&&e.toMs>e.fromMs&&e.toMs<=data.lastMs
  &&valid(e.queries)&&e.queries>0&&valid(e.samples)&&e.samples>0&&valid(e.distinctDays)&&e.distinctDays<=28
  &&[e.warmupDays,e.minSamples,e.minDays].every(n=>valid(n)&&n>0)
  &&(mature?Number.isFinite(e.meanQueries)&&e.meanQueries>=0:e.meanQueries===null)
  &&Array.isArray(e.recordTypes)&&e.recordTypes.length>0&&e.recordTypes.length<=18
  &&new Set(e.recordTypes.map(row=>row.type)).size===e.recordTypes.length
  &&Math.abs(e.recordTypes.reduce((sum,row)=>sum+row.share,0)-1)<1e-8
  &&e.domains.method==='sha256-hll-256'&&valid(e.domains.estimatedCount)&&e.domains.estimatedCount<=e.queries
  &&(mature?share(e.domains.meanShareEstimate):e.domains.meanShareEstimate===null));
 const metric=(value,label)=>{
  const card=node('div','','card');
  card.append(node('b',String(value)),node('span',label));
  return card;
 };
 const metrics=node('div','','first-seen-metrics');
 metrics.append(metric(e.queries,'Queries'),metric('≈ '+e.domains.estimatedCount,'Distinct domains'));
 const rows=node('ul','','behavior-rows');
 for(const item of e.recordTypes){
  check(typeof item.type==='string'&&/^[A-Z0-9]{1,12}$/.test(item.type)&&share(item.share)
   &&(mature?share(item.meanShare):item.meanShare===null));
  const row=node('li','');
  row.append(node('b',item.type),node('span',percent(item.share)+(mature?' · mean '+percent(item.meanShare):'')));
  rows.append(row);
 }
 const context=(data.slot<24?'Weekdays':'Weekends')+' · '+String(data.slot%24).padStart(2,'0')+':00 UTC';
 const learning=mature?'Smoothed volume '+e.meanQueries.toFixed(1)+' queries per window.':
  'Learning needs '+e.warmupDays+' days, '+e.minSamples+' samples and '+e.minDays+' distinct days.';
 return [node('h3',context),node('p',when(e.fromMs)+' → '+when(e.toMs)),metrics,
  node('p',e.samples+' samples · '+e.distinctDays+' recent days. '+learning),rows,
  node('p','Observed windows only. Domain counts use a local estimate. Averages include the latest learned window.','muted')];
}

export function initBehavior(){
 const panel=find('profile');
 if(!panel)return ()=>{};
 const form=find('form'),fields=form.elements,status=find('status'),summary=find('summary'),actions=find('actions');
 const preview=find('preview'),confirm=find('confirm'),apply=find('apply');
 const operations=['enroll','reset','remove'];
 let pending=null,controller=null,selection=null,serial=0;
 const chooseScope=()=>{
  const kind=fields.kind.value;
  if(kind==='client')return {kind,id:fields.address.value.trim()};
  if(kind==='instance')return {kind,id:instance};
  return {kind,id:fields.segment.value.trim(),revision:Number(fields.generation.value)};
 };
 let instance=null;
 function clear(){
  serial++;
  controller?.abort();
  controller=null;
  selection=null;
  pending=null;
  actions.hidden=preview.hidden=true;
  confirm.checked=false;
  apply.disabled=true;
  summary.replaceChildren();
  form.querySelector('button').disabled=false;
  for(const name of operations)find(name).disabled=false;
 }
 function changed(){
  clear();
  const kind=fields.kind.value;
  for(const [id,key,on] of [['address','address',kind==='client'],['segment','segment',kind==='segment'],['generation','generation',kind==='segment']]){
   find(id).hidden=!on;
   fields[key].required=on;
   fields[key].disabled=!on;
  }
  status.textContent='Read the selected scope to check its learning status.';
 }
 function display(data,scope){
  const content=evidence(data);
  selection={scope,revision:data.revision};
  actions.hidden=false;
  find('enroll').hidden=data.registered;
  find('reset').hidden=find('remove').hidden=!data.registered;
  find('notice').textContent=data.registered?'Reset clears every time slot for this scope. Remove also stops learning.':
   'Up to eight scopes. Atlas learns from future closed windows and retains aggregate samples for up to 28 days.';
  summary.replaceChildren(...content);
  status.textContent=data.degraded?'Profile update failed. Read again before resetting.':
   !data.registered?'Learning is off for this scope.':!data.evidence?'No usable samples for this UTC hour yet.':
   data.state==='learning'?'Learning local DNS patterns':'Local DNS patterns';
 }
 async function request(body){
  clear();
  const id=serial,read=body.action==='inspect',abort=new AbortController();
  controller=abort;
  form.querySelector('button').disabled=true;
  status.textContent=read?'Reading DNS behavior…':'Saving profile change…';
  try{
   const response=await fetch('/api/v1/security/behavior',{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify(body),signal:abort.signal});
   const data=await response.json();
   if(id!==serial||!panel.open||panel.hidden)return;
   if(!response.ok){
    status.textContent=response.status===401?'Sign in again.':response.status===429?'Wait a few seconds and read again.':
     response.status===400?'Check the IP or segment revision.':response.status===409?
      data.error==='security-core-profile-capacity'?'Eight scopes selected. Remove a profile before enrolling another.':'The profile changed. Read it again.':
      read?'Atlas is busy. Read again later.':'Change unconfirmed. Read the profile again before retrying.';
    return;
   }
   if(read)display(data,body.scope);
   else{
    check(data.version===1&&data.registered===(body.action!=='remove')&&(data.registered?revision(data.revision):data.revision===null));
    status.textContent=body.action==='remove'?'Profile removed. Learning stopped.':
     body.action==='reset'?'Profile reset. Learning starts with the next full window.':'Profile enrolled. Learning starts with the next full window.';
   }
  }catch{
   if(id===serial){
    clear();
    status.textContent=read?'Could not validate this profile.':'Change unconfirmed. Read the profile again before retrying.';
   }
  }finally{if(id===serial){controller=null;form.querySelector('button').disabled=false;}}
 }
 form.addEventListener('input',changed);
 form.addEventListener('submit',event=>{
  event.preventDefault();
  if(!panel.open||panel.hidden||controller)return;
  request({action:'inspect',scope:chooseScope()});
 });
 for(const action of operations)find(action).addEventListener('click',()=>{
  if(!selection||controller||find(action).hidden)return;
  pending=action;
  const scope=selection.scope;
  const target=scope.kind==='instance'?'this instance':scope.id+(scope.kind==='segment'?' revision '+scope.revision:'');
  const prompt={enroll:'Start learning for ',reset:'Delete all saved time slots and restart learning for ',remove:'Delete the profile and stop learning for '}[action];
  confirm.closest('label').querySelector('span').textContent=prompt+target+'.';
  preview.hidden=false;
  apply.disabled=true;
  confirm.checked=false;
  confirm.focus();
 });
 confirm.addEventListener('change',()=>{apply.disabled=!confirm.checked||!pending;});
 find('cancel').addEventListener('click',()=>{pending=null;preview.hidden=true;confirm.checked=false;apply.disabled=true;});
 apply.addEventListener('click',()=>{
  if(!pending||!selection||!confirm.checked||panel.hidden||!panel.open||controller)return;
  request({...selection,action:pending,confirmation:'profile-'+pending});
 });
 panel.addEventListener('toggle',()=>{if(!panel.open)changed();});
 document.addEventListener('atlas-client-selected',e=>{
  if(panel.hidden||e.detail?.instance!==instance||typeof e.detail?.client!=='string')return;
  fields.kind.value='client';
  fields.address.value=e.detail.client;
  changed();
 });
 changed();
 return (enabled,currentInstance)=>{
  clear();
  instance=currentInstance;
  panel.hidden=enabled!==true||typeof instance!=='string'||!instance;
  if(panel.hidden){panel.open=false;fields.address.value='';fields.segment.value='';fields.generation.value='';}
  changed();
 };
}
