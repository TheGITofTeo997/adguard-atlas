import { bindGeographyPanel } from './country-analytics-ui.js';
const number=new Intl.NumberFormat('en');
const stamp=value=>new Date(value).toISOString().slice(5,16).replace('T',' ');
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
const count=value=>Number.isSafeInteger(value)&&value>=0;
export function validateGeographicHistory(data,window){
 const minutes=window==='24h'?1440:window==='7d'?10080:0,bucket=window==='24h'?60:360;
 if(!minutes||data?.window!==window||data.scope!=='current-instance-unfiltered-rollups'||data.unit!=='observed-country-hit'||
  data.upstreamComplete!==false||data.unknownHits!==null||data.currentMinuteExcluded!==true||
  !count(data.fromMs)||!count(data.toMs)||data.toMs>8.64e15||data.toMs-data.fromMs!==minutes*60000||
  data.bucketMinutes!==bucket||!['partial','gapped'].includes(data.coverage)||!Array.isArray(data.countries)||data.countries.length>20||
  !data.countries.every(row=>typeof row.country==='string'&&row.country.length>0&&row.country.length<=96&&count(row.hits))||
  new Set(data.countries.map(row=>row.country)).size!==data.countries.length||
  !Array.isArray(data.points)||data.points.length!==minutes/bucket)throw Error('Invalid geographic history');
 const sums=new Map(data.countries.map(row=>[row.country,0]));
 for(const [index,point]of data.points.entries()){
  if(point.fromMs!==data.fromMs+index*bucket*60000||point.toMs!==point.fromMs+bucket*60000||
   !count(point.queries)||!count(point.blocked)||point.blocked>point.queries||
   !count(point.recordedQueryMinutes)||point.recordedQueryMinutes>bucket||
   !count(point.countryHits)||!count(point.otherCountryHits)||!count(point.knownGapCount)||
   point.coverage!==(point.knownGapCount?'gapped':'partial')||
   !Array.isArray(point.countries)||point.countries.length!==data.countries.length)throw Error('Invalid history point');
  let selected=0;
  for(const [i,row]of point.countries.entries()){
   if(row.country!==data.countries[i].country||!count(row.hits))throw Error('Invalid history series');
   selected+=row.hits;sums.set(row.country,sums.get(row.country)+row.hits);
  }
  if(selected+point.otherCountryHits!==point.countryHits)throw Error('Invalid history total');
 }
 if(data.coverage!==(data.points.some(point=>point.knownGapCount)?'gapped':'partial'))throw Error('Invalid history coverage');
 if(data.countries.some(row=>sums.get(row.country)!==row.hits))throw Error('Invalid history denominator');
 return data;
}
export function renderGeographicHistory(target,response,window=response.window){
 const data=validateGeographicHistory(response,window);
 const heading=el('p',stamp(data.fromMs)+' to '+stamp(data.toMs)+' UTC · '+data.bucketMinutes+' minute buckets');
 const help=el('p','Current instance, unfiltered rollups. Country hits count a query once per observed country; multiple countries can exceed the query count. Query counts include blocked and pending enrichment. Unknown geography is unavailable. The current minute is excluded. Empty buckets do not prove absence of DNS traffic. The selector lists the top 20 country names; All includes other countries. Source versions and country codes are unavailable in these legacy rollups.');help.className='muted';
 const coverage=el('p','Coverage '+data.coverage+' · upstream completeness unknown. Recorded query minutes do not establish continuous upstream coverage.');coverage.className='muted';
 const label=el('label','Country series '),select=el('select');select.setAttribute('aria-label','History country series');
 select.append(new Option('All observed country hits',''));
 for(const row of data.countries)select.append(new Option(row.country+' · '+number.format(row.hits)+' hits',row.country));
 label.append(select);
 const chart=el('div'),detail=el('details'),summary=el('summary','Bucket values and coverage'),table=el('table');table.className='history-table';
 const head=el('thead'),headers=el('tr');
 for(const text of ['UTC interval','Queries','Country hits','Recorded minutes','Coverage']){const th=el('th',text);th.scope='col';headers.append(th);}head.append(headers);
 const body=el('tbody');table.append(el('caption','Historical observations with partial coverage'),head,body);detail.append(summary,table);
 function draw(){
  const values=data.points.map(point=>select.value?point.countries.find(row=>row.country===select.value).hits:point.countryHits);
  const max=Math.max(1,...values),ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 320 108');svg.setAttribute('role','img');svg.setAttribute('aria-label',(select.value||'All observed countries')+' country hits by UTC bucket. Maximum '+Math.max(...values)+'. Read the values table for coverage.');
  const title=document.createElementNS(ns,'title');title.textContent='Observed country hits, coverage '+data.coverage;svg.append(title);
  const line=document.createElementNS(ns,'polyline');line.setAttribute('points',values.map((value,i)=>(8+i*304/(values.length-1))+','+(98-value/max*86)).join(' '));line.setAttribute('class','history-line');svg.append(line);
  chart.replaceChildren(svg,el('p','Observed country hits per bucket · max '+number.format(Math.max(...values))+' · '+stamp(data.fromMs)+' → '+stamp(data.toMs)+' UTC'));
  body.replaceChildren();
  data.points.forEach((point,i)=>{
   const row=el('tr');for(const text of [stamp(point.fromMs)+'–'+stamp(point.toMs),number.format(point.queries),number.format(values[i]),point.recordedQueryMinutes+'/'+data.bucketMinutes,point.coverage+(point.knownGapCount?' ('+point.knownGapCount+' gaps)':'')])row.append(el('td',text));body.append(row);
  });
 }
 select.addEventListener('change',draw);draw();
 target.replaceChildren(heading,help,coverage,label,chart,detail);
}
export function initGeographicHistory(){
 return bindGeographyPanel('history','/api/v1/geography/history',validateGeographicHistory,renderGeographicHistory,()=>{},
  code=>code==='geography-history-budget'?'History exceeds its read or response budget. Try 24h. No partial series is shown.':'History is unavailable. Storage pressure or collection backlog may defer this read. Try again later.');
}
