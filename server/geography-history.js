const MINUTE=60_000;
const WINDOWS={'24h':{minutes:1440,bucket:60},'7d':{minutes:10080,bucket:360}};
export const HISTORY_LIMITS=Object.freeze({countries:50_000,queries:10_080,bytes:131_072});
// Both primary keys lead with minute. Materialized inputs stop at cap + 1
// before grouping, even when unrelated instances fill the range.
export const GEOGRAPHIC_HISTORY_SQL=`
WITH c AS MATERIALIZED (
 SELECT minute,instance,country,hits FROM country_rollups
 WHERE minute >= $from AND minute < $to ORDER BY minute,instance,country LIMIT $countries
), q AS MATERIALIZED (
 SELECT minute,instance,queries,blocked FROM query_rollups
 WHERE minute >= $from AND minute < $to ORDER BY minute,instance LIMIT $queries
), scanned AS (
 SELECT (SELECT count(*) FROM c) countryRows,(SELECT count(*) FROM q) queryRows
), known AS MATERIALIZED (
 SELECT minute,trim(country) country,hits FROM c
 WHERE (SELECT countryRows FROM scanned)<$countries AND (SELECT queryRows FROM scanned)<$queries
 AND instance=$instance AND hits>0 AND length(trim(country)) BETWEEN 1 AND 96 AND lower(trim(country))!='unknown'
), top AS MATERIALIZED (
 SELECT country,sum(hits) hits FROM known GROUP BY country ORDER BY hits DESC,country COLLATE BINARY LIMIT 20
), output AS (
 SELECT 'top' kind,-1 bucket,country,hits value,0 blocked,0 minutes FROM top
 UNION ALL
 SELECT 'country',CAST((minute-$from)/$bucket AS INTEGER),country,sum(hits),0,0 FROM known
 WHERE country IN (SELECT country FROM top) GROUP BY 2,3
 UNION ALL
 SELECT 'total',CAST((minute-$from)/$bucket AS INTEGER),NULL,sum(hits),0,0 FROM known GROUP BY 2
 UNION ALL
 SELECT 'queries',CAST((minute-$from)/$bucket AS INTEGER),NULL,sum(queries),sum(blocked),count(*) FROM q
 WHERE (SELECT countryRows FROM scanned)<$countries AND (SELECT queryRows FROM scanned)<$queries
 AND instance=$instance GROUP BY 2
)
SELECT scanned.*,output.* FROM scanned LEFT JOIN output ON 1
`;
function overlapping(gap,from,to){
 if(!Number.isFinite(gap?.from)||!Number.isFinite(gap?.to)||gap.to<gap.from)return false;
 return gap.from===gap.to?gap.from>=from&&gap.from<to:gap.from<to&&gap.to>from;
}
export function createGeographicHistory({analyticsStore,instance,now=Date.now,limits=HISTORY_LIMITS}){
 for(const key of ['countries','queries','bytes'])if(!Number.isSafeInteger(limits[key])||limits[key]<1||limits[key]>HISTORY_LIMITS[key])throw TypeError('Invalid history budget');
 let query;const cache=new Map();
 return window=>{
  if(!Object.hasOwn(WINDOWS,window))throw TypeError('Invalid history window');
  const to=Math.floor(now()/MINUTE),cached=cache.get(window);
  if(cached?.to===to)return cached.value;
  const {minutes,bucket}=WINDOWS[window],from=to-minutes;
  query??=analyticsStore.db.prepare(GEOGRAPHIC_HISTORY_SQL);
  const rows=query.all({$from:from,$to:to,$bucket:bucket,$instance:instance,$countries:limits.countries+1,$queries:limits.queries+1});
  const save=value=>{cache.set(window,{to,value});return value;};
  if(rows[0].countryRows>limits.countries||rows[0].queryRows>limits.queries)return save(null);
  const state=analyticsStore.state(instance),gaps=Array.isArray(state?.gaps)?state.gaps.slice(-100):[];
  const countries=rows.filter(r=>r.kind==='top').map(r=>({country:r.country,hits:r.value}))
    .sort((a,b)=>b.hits-a.hits||(a.country<b.country?-1:a.country>b.country?1:0));
  const points=Array.from({length:minutes/bucket},(_,i)=>{
   const fromMs=(from+i*bucket)*MINUTE,toMs=fromMs+bucket*MINUTE;
   const knownGapCount=gaps.filter(g=>overlapping(g,fromMs,toMs)).length;
   return {fromMs,toMs,coverage:knownGapCount?'gapped':'partial',knownGapCount,
     queries:0,blocked:0,recordedQueryMinutes:0,countryHits:0,otherCountryHits:0,
     countries:countries.map(row=>({country:row.country,hits:0}))};
  });
  for(const row of rows){
   const point=points[row.bucket];if(!point)continue;
   if(row.kind==='queries'){point.queries=row.value;point.blocked=row.blocked;point.recordedQueryMinutes=row.minutes;}
   else if(row.kind==='total')point.countryHits=row.value;
   else if(row.kind==='country')point.countries.find(c=>c.country===row.country).hits=row.value;
  }
  for(const point of points)point.otherCountryHits=point.countryHits-point.countries.reduce((sum,c)=>sum+c.hits,0);
  const value={window,scope:'current-instance-unfiltered-rollups',unit:'observed-country-hit',
   fromMs:from*MINUTE,toMs:to*MINUTE,bucketMinutes:bucket,currentMinuteExcluded:true,
   coverage:gaps.some(g=>overlapping(g,from*MINUTE,to*MINUTE))?'gapped':'partial',
   unknownHits:null,upstreamComplete:false,countries,points};
  if(Buffer.byteLength(JSON.stringify(value))>limits.bytes)return save(null);
  return save(value);
 };
}
export function registerGeographicHistoryRoutes(app,{enabled=false,analyticsStore=null,instance,canRead=()=>true}={}){
 const available=enabled===true&&analyticsStore!=null&&typeof instance==='string'&&instance!=='';
 const route='/api/v1/geography/history';let history;
 app.head(route,(_req,res)=>res.set('Cache-Control','no-store').status(available?204:404).end());
 app.get(route,(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!available)return res.status(404).json({error:'geography-history-unavailable'});
  const window=req.query?.window??'24h';
  if(typeof window!=='string'||!Object.hasOwn(WINDOWS,window)||Object.keys(req.query??{}).some(k=>k!=='window'))return res.status(400).json({error:'unsupported-geography-history-filter'});
  try{
   if(!canRead())return res.status(503).json({error:'geography-history-deferred'});
   history??=createGeographicHistory({analyticsStore,instance});const result=history(window);
   return result===null?res.status(503).json({error:'geography-history-budget'}):res.json(result);
  }catch{return res.status(503).json({error:'geography-history-unavailable'});}
 });
}
