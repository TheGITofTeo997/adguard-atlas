import { regionForTerritory } from './territory-regions.js';
const LIMIT=128,ASSOCIATIONS=32;
const text=value=>typeof value==='string'&&value.length<=253&&!/[\u0000-\u001f\u007f]/.test(value)?value.normalize('NFKC').trim().replace(/\s+/g,' '):'';
export function normalizeProviderGroups(input=[]){
 if(!Array.isArray(input)||input.length>32)throw TypeError('At most 32 provider groups are supported');
 const ids=new Set(),assigned=new Set();
 return input.map(group=>{
  if(!group||typeof group.id!=='string'||Object.keys(group).some(key=>!['id','name','asns'].includes(key))||!/^[-a-z0-9]{1,32}$/.test(group.id)||
    ids.has(group.id)||!text(group.name)||text(group.name).length>80||!Array.isArray(group.asns)||!group.asns.length||group.asns.length>256)throw TypeError('Invalid provider group');
  ids.add(group.id);
  for(const asn of group.asns){if(!Number.isInteger(asn)||asn<1||asn>4294967295||assigned.has(asn))throw TypeError('ASN assignments must be unique');assigned.add(asn);}
  return {id:group.id,name:text(group.name),asns:[...group.asns]};
 });
}
export function buildNetworkIntelligence(snapshot,{groups=[],weighted=false,check=()=>{}}={}){
 const configured=normalizeProviderGroups(groups),groupFor=new Map();
 for(const group of configured)for(const asn of group.asns)groupFor.set(asn,group);
 if(!snapshot||!Array.isArray(snapshot.queries)||snapshot.queries.length>(weighted?2048:1000))throw TypeError('Invalid network snapshot');
 const asns=new Map(),organizations=new Map(),providers=new Map();
 const result={state:'ready',coverage:'partial',eligibleQueries:0,unknownAsnQueries:0,unknownOrganizationQueries:0,unmappedProviderQueries:0};
 let overBudget=false;
 function get(map,key,label){
  if(!map.has(key)){
   if(map.size>=LIMIT){overBudget=true;return null;}
   map.set(key,{key,label,hits:0,countries:new Set(),ips:new Set(),clients:new Set(),domains:new Set(),names:new Set(),asns:new Set(),sources:new Set(),versions:new Set(),truncated:new Set()});
  }return map.get(key);
 }
 function associate(row,field,value){
  if(!value)return;
  if(row[field].has(value))return;
  if(row[field].size>=ASSOCIATIONS){row.truncated.add(field);return;}
  row[field].add(value);
 }
 for(const query of snapshot.queries){
  check();
  const weight=weighted?query.weight:1;
  if(!Number.isSafeInteger(weight)||weight<1)throw TypeError('Invalid network weight');
  if(query.query?.filtered)continue;
  if(!Array.isArray(query.messages)||query.messages.length>64)return {state:'budget-exceeded'};
  result.eligibleQueries+=weight;
  if(!Number.isSafeInteger(result.eligibleQueries))return {state:'budget-exceeded'};
  const counted=new Set();let unknownAsn=false,unknownOrganization=false,unmapped=false;
  if(!query.messages.length){unknownAsn=true;unknownOrganization=true;}
  for(const message of query.messages){
   const d=message.destination;
   if(message.data?.provenance!=='observed'||!text(d?.asnSource)){unknownAsn=true;unknownOrganization=true;continue;}
   const validAsn=Number.isInteger(d.asn)&&d.asn>0&&d.asn<=4294967295;
   const organization=text(d.organization);
   const rows=[];
   if(validAsn){
    rows.push(get(asns,String(d.asn),'AS'+d.asn));
    const group=groupFor.get(d.asn);
    if(group)rows.push(get(providers,group.id,group.name));else unmapped=true;
   }else unknownAsn=true;
   if(organization)rows.push(get(organizations,organization.toLowerCase(),organization));else unknownOrganization=true;
   for(const row of rows){
    if(!row)continue;
    const token=(asns.get(row.key)===row?'asn:':organizations.get(row.key)===row?'org:':'provider:')+row.key;
    if(!counted.has(token)){row.hits+=weight;counted.add(token);}
    associate(row,'clients',text(query.query?.client));
    associate(row,'domains',text(query.query?.domain));
    associate(row,'ips',text(message.data?.ip));
    associate(row,'names',organization);
    if(validAsn)associate(row,'asns',String(d.asn));
    associate(row,'sources',text(d.asnSource));
    associate(row,'versions',text(d.asnVersion));
    if(text(d.geoSource)&&regionForTerritory(d.countryCode))associate(row,'countries',d.countryCode.toUpperCase());
   }
  }
  if(unknownAsn)result.unknownAsnQueries+=weight;
  if(unknownOrganization)result.unknownOrganizationQueries+=weight;
  if(unmapped)result.unmappedProviderQueries+=weight;
 }
 if(overBudget)return {state:'budget-exceeded'};
 for(const map of [asns,organizations,providers]){
  let total=0;for(const row of map.values()){total+=row.hits;if(!Number.isSafeInteger(total))return {state:'budget-exceeded'};}
 }
 const output=map=>[...map.values()].sort((a,b)=>b.hits-a.hits||(a.key<b.key?-1:a.key>b.key?1:0)).map(row=>({
  key:row.key,label:row.label,hits:row.hits,
  ...Object.fromEntries(['countries','ips','clients','domains','names','asns','sources','versions'].map(field=>[field,[...row[field]].sort()])),
  truncated:[...row.truncated].sort()
 }));
 return {...result,asns:output(asns),organizations:output(organizations),providers:output(providers),unit:'distinct-query-network-hit'};
}
