import { buildSegmentDashboard } from './segment-dashboard.js';
const node=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
export function initSegmentDashboard(getGroups=()=>[]) {
 const panel=document.getElementById('segment-dashboard'),target=document.getElementById('segment-dashboard-results'),status=document.getElementById('segment-dashboard-status');
 let enabled=false,snapshot=null,signature=null;
 function render(){
  if(!enabled||!panel.open||!snapshot)return;
  const result=buildSegmentDashboard(snapshot,{groups:getGroups()}),next=JSON.stringify(result);if(next===signature)return;signature=next;target.replaceChildren();
  if(result.state!=='ready'){status.textContent='Segment dashboard unavailable within its budget ('+result.reason+'). Narrow the live filters.';return;}
  status.textContent=result.queryCount+' queries · '+result.unknownSegmentQueries+' without segment metadata · coverage partial. Same filtered retained live window as map/log/export. Unknown filter '+result.diagnostics.unknown+', pending '+result.diagnostics.pending+', incomplete '+result.diagnostics.incomplete+', omitted '+result.diagnostics.omitted+', evicted '+result.diagnostics.evicted+'.';
  for(const row of result.segmentRows){
   const section=node('section',''),title=node('h3',row.assignment.name+' · '+(row.assignment.segmentId??'unassigned')+' · revision '+row.assignment.revision);section.style.borderLeftColor=row.assignment.color;
   const button=node('button','Filter '+(row.assignment.segmentId??'unassigned')+' (all retained revisions)');button.type='button';button.className='link';button.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('atlas-live-segment-filter',{detail:{segment:row.assignment.segmentId??'unassigned',instance:row.instance}})));
   section.append(title,node('p',row.instance+' · '+row.queries+' queries · blocked '+(row.blockedRate===null?'N/D':(row.blockedRate*100).toFixed(1)+'%')+' ('+row.blockedQueries+'/'+row.knownFilteringQueries+' known filtering; '+row.unknownFilteringQueries+' unknown)'),
    node('p',row.countryHits+' query-country hits · '+row.distinctCountries+' distinct territories · located '+row.locatedQueries+'/'+row.eligibleQueries+' eligible queries · unlocated '+row.unlocatedQueries+' · mixed unknown '+row.partialLocationQueries),
    node('p','Countries, top 10: '+(row.countries.map(c=>c.key+' '+c.hits).join(', ')||'No sourced observations')),
    node('p',row.providerHits+' query-provider hits · '+row.distinctProviders+' providers · unknown evidence for '+row.unknownProviderQueries+' eligible queries. Top 5: '+(row.providers.map(p=>p.label+' ['+p.kind+'] '+p.hits).join(', ')||'No sourced observations')),
    node('p','New countries: N/D · previous period: N/D in this live window. Use Segment history for closed periods when capture is enabled.'),button);if(row.assignment.status==='unassigned')section.append(node('p','Unassigned reasons: '+Object.entries(row.assignmentReasons).map(([reason,count])=>reason+' '+count).join(', ')));target.append(section);
  }
  if(!result.segmentRows.length)target.append(node('p','No prepared segment observations in this selection. Missing metadata is unavailable, not Unassigned.'));
  const domains=node('section','');domains.append(node('h3','Requested domains across observed segments'),node('p',result.distinctRequestedDomains+' distinct domains · showing top 20. Names are DNS questions, not resolved endpoint identity. One named segment means observed here in this filtered window, not exclusive on the network; missing or Unassigned sources may also request it. Revisions of the same stable segment ID count together.'));
  for(const d of result.domains){const item=node('p','');const button=node('button',d.key+' · '+d.hits+' queries · '+d.namedSegmentCount+' named segments · unassigned '+d.unassignedQueries+' · unavailable '+d.unclassifiedQueries);button.type='button';button.className='link';button.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('atlas-live-domain-filter',{detail:d.key})));item.append(button);domains.append(item);}target.append(domains);
 }
 panel.addEventListener('toggle',()=>{if(panel.open)render();});
 return {sync(available){enabled=available===true;panel.hidden=!enabled;if(!enabled){snapshot=null;signature=null;target.replaceChildren();status.textContent='';panel.open=false;}else render();},update(value){snapshot=value;render();}};
}
