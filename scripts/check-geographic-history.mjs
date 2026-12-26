import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { GEOGRAPHIC_HISTORY_SQL, createGeographicHistory, registerGeographicHistoryRoutes } from '../server/geography-history.js';
import { validateGeographicHistory } from '../public/geography-history-ui.js';
const to=1_000_000,minute=60_000;
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE country_rollups(minute INTEGER,instance TEXT,country TEXT,hits INTEGER,PRIMARY KEY(minute,instance,country)); CREATE TABLE query_rollups(minute INTEGER,instance TEXT,queries INTEGER,blocked INTEGER,nxdomain INTEGER,cached INTEGER,PRIMARY KEY(minute,instance));');
 let reads=0,clock=to*minute+1234,gaps=[];
 const store={db:{prepare(sql){const stmt=db.prepare(sql);return{all(p){reads++;return stmt.all(p);}};}},state(){return{gaps};}};
 const c=db.prepare('INSERT INTO country_rollups VALUES (?,?,?,?)'),q=db.prepare('INSERT INTO query_rollups VALUES (?,?,?,?,0,0)');
 return{db,store,c:(at,country,hits=1,instance='fixture')=>c.run(at,instance,country,hits),
 q:(at,queries=1,blocked=0,instance='fixture')=>q.run(at,instance,queries,blocked),
 history:limits=>createGeographicHistory({analyticsStore:store,instance:'fixture',now:()=>clock,limits}),
 reads:()=>reads,next:()=>clock+=minute,setGaps:value=>gaps=value};
}
test('24h uses closed minute windows and counts independent query and multi-country observations',t=>{
 const f=fixture(t);
 f.q(to-1440,1);f.q(to-1,2,1);f.q(to,999);f.q(to-1441,999);
 f.c(to-1440,'France',1);f.c(to-1440,'Japan',1);f.c(to-1,'France',1);
 f.c(to-1,'Unknown',500);f.c(to,'Ongoing',999);f.c(to-1441,'Old',999);f.c(to-1,'Other instance',999,'other');
 f.db.exec('PRAGMA query_only=ON');
 const result=f.history()('24h');validateGeographicHistory(result,'24h');
 assert.equal(result.points.length,24);assert.equal(result.bucketMinutes,60);
 assert.deepEqual(result.countries,[{country:'France',hits:2},{country:'Japan',hits:1}]);
 assert.equal(result.points[0].queries,1);assert.equal(result.points[0].countryHits,2);
 assert.equal(result.points[0].recordedQueryMinutes,1);assert.equal(result.points[23].blocked,1);
 assert.equal(result.unknownHits,null);assert.equal(result.upstreamComplete,false);
 assert.equal(result.points.reduce((n,p)=>n+p.queries,0),3);
 assert.doesNotMatch(JSON.stringify(result),/Ongoing|Other instance|Old|Unknown/);
});
test('top 20 series retain full denominators through otherCountryHits, exact zeros and gaps',t=>{
 const f=fixture(t);for(let i=0;i<22;i++)f.c(to-1,'Country '+String(i).padStart(2,'0'),i+1);
 f.setGaps([{from:(to-60)*minute,to:(to-60)*minute},{from:to*minute,to:to*minute},{from:null,to:to*minute}]);
 const result=f.history()('24h');validateGeographicHistory(result,'24h');
 assert.equal(result.countries.length,20);assert.equal(result.countries[0].hits,22);
 assert.equal(result.points[23].countryHits,253);assert.equal(result.points[23].otherCountryHits,3);
 assert.equal(result.points[22].knownGapCount,0);assert.equal(result.points[23].knownGapCount,1);
 assert.equal(result.coverage,'gapped');assert.equal(result.points[0].countryHits,0);
});
test('7d is 28 six-hour buckets and both accepted/refused windows cache per minute',t=>{
 const f=fixture(t);f.c(to-10080,'Italy',3);f.q(to-10080);
 const read=f.history();const result=read('7d');validateGeographicHistory(result,'7d');
 assert.equal(result.points.length,28);assert.equal(result.points[0].countryHits,3);
 assert.equal(read('7d'),result);assert.equal(f.reads(),1);
 f.next();assert.notEqual(read('7d'),result);assert.equal(f.reads(),2);
 const tiny=f.history({countries:1,queries:1,bytes:131072});f.c(to-1,'France',2);f.c(to-2,'Japan',1);
 assert.equal(tiny('24h'),null);assert.equal(tiny('24h'),null);assert.equal(f.reads(),3);
});
test('each input cap counts unrelated instances and response overflow refuses all data',t=>{
 const f=fixture(t);f.q(to-1);f.q(to-1,1,0,'other');
 assert.equal(f.history({countries:10,queries:1,bytes:131072})('24h'),null);
 f.c(to-1,'France');f.c(to-1,'Japan',1,'other');
 assert.equal(f.history({countries:1,queries:10,bytes:131072})('24h'),null);
 assert.equal(f.history({countries:10,queries:10,bytes:1})('24h'),null);
 assert.throws(()=>f.history({countries:50001,queries:10080,bytes:131072}));
});
test('SQL uses indexed minute ranges without raw tables and bounds worst-case selection',t=>{
 const f=fixture(t),params={$from:to-10080,$to:to,$bucket:360,$instance:'fixture',$countries:50001,$queries:10081};
 const plan=f.db.prepare('EXPLAIN QUERY PLAN '+GEOGRAPHIC_HISTORY_SQL).all(params).map(r=>r.detail).join('\n');
 assert.match(plan,/SEARCH country_rollups USING INDEX .*minute>\? AND minute<\?/);
 assert.match(plan,/SEARCH query_rollups USING INDEX .*minute>\? AND minute<\?/);
 assert.doesNotMatch(plan,/SCAN country_rollups|SCAN query_rollups|dns_events|dns_answers/);
 f.db.exec('BEGIN');for(let i=0;i<50000;i++)f.c(to-1-Math.floor(i/100),'Country '+i%100);for(let i=0;i<10080;i++)f.q(to-1-i);f.db.exec('COMMIT');
 const acceptedStart=performance.now(),accepted=f.history()('7d');validateGeographicHistory(accepted,'7d');
 assert.equal(accepted.points.reduce((sum,p)=>sum+p.countryHits,0),50000);assert.equal(accepted.points.reduce((sum,p)=>sum+p.queries,0),10080);
 t.diagnostic('50,000 country + 10,080 query rollups accepted, local SQLite ms '+(performance.now()-acceptedStart).toFixed(2));
 f.c(to-501,'Overflow');f.db.exec('PRAGMA query_only=ON');
 const start=performance.now();assert.equal(f.history()('7d'),null);
 t.diagnostic('50,001-row refusal on local SQLite, ms '+(performance.now()-start).toFixed(2));
});
test('routes reject unsupported filters, remain off without DB access and defer before querying',t=>{
 const f=fixture(t);
 function router(options){
  const handlers={};registerGeographicHistoryRoutes({head(p,h){handlers.HEAD=h;},get(p,h){handlers.GET=h;}},options);
  return(verb,query={})=>{const reply={status:200};const res={set(k,v){assert.equal(k,'Cache-Control');assert.equal(v,'no-store');return res;},status(n){reply.status=n;return res;},end(){return res;},json(body){reply.body=body;return res;}};handlers[verb]({query},res);return reply;};
 }
 for(const opts of [{},{enabled:'true'},{enabled:true,analyticsStore:null},{enabled:true,instance:''}]){
  const route=router({analyticsStore:f.store,instance:'fixture',...opts});assert.equal(route('HEAD').status,404);assert.equal(route('GET').status,404);
 }
 let allowed=false;const route=router({enabled:true,analyticsStore:f.store,instance:'fixture',canRead:()=>allowed});
 assert.equal(route('HEAD').status,204);assert.equal(f.reads(),0);
 for(const query of [{window:['24h','7d']},{window:'365d'},{window:'7d',client:'x'},{country:'FR'},{fromMs:'1'},{window:'toString'}])assert.equal(route('GET',query).status,400);
 assert.equal(route('GET').body.error,'geography-history-deferred');assert.equal(f.reads(),0);
 allowed=true;assert.equal(route('GET').status,200);assert.equal(f.reads(),1);
});
test('browser validation refuses inconsistent denominators and fabricated coverage',t=>{
 const f=fixture(t);f.c(to-1,'France');const result=f.history()('24h');
 for(const mutate of [v=>v.points[0].countryHits++,v=>v.countries[0].hits++,v=>v.upstreamComplete=true,v=>v.points[0].recordedQueryMinutes=61,v=>v.points.pop(),v=>v.fromMs--]){
  const value=structuredClone(result);mutate(value);assert.throws(()=>validateGeographicHistory(value,'24h'));
 }
});
