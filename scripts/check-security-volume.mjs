import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeVolumeRule, normalizeSecurityVolumeBucket, assessSecurityVolume as assess, learnSecurityVolume as learn} from '../server/security-volume.js';
const DAY=86400000, WIDTH=300000, START=Date.UTC(2026,11,7,9), NOW=START+10*DAY;
const bucket=(fromMs=NOW,queries=100,extra={})=>({instance:'fixture',scope:{kind:'client',id:'192.0.2.1'},fromMs,toMs:fromMs+WIDTH,queries,blocked:0,nxdomain:0,coverage:'observed',collector:'ready',acquisition:'live',closed:true,...extra});
function mature({queries=100,scope={kind:'client',id:'192.0.2.1'},offset=0}={}){
 let state=null;for(let day=0;day<10;day++){const from=START+day*DAY+offset;if([0,6].includes(new Date(from).getUTCDay()))continue;
  for(let i=0;i<4;i++){const value=learn(bucket(from+i*WIDTH,queries,{scope}),state);assert(value.trained);state=value.state;}}
 return state;
}
test('default rule follows the booklet with strict bounded configuration',()=>{
 const r=normalizeVolumeRule();assert.equal(r.bucketMinutes,5);assert.equal(r.factor,3);assert.equal(r.minDelta,100);assert.equal(r.consecutive,2);assert.equal(r.warmupDays,7);assert(Object.isFrozen(r));
 for(const rule of [{version:2},{bucketMinutes:7},{factor:Infinity},{factor:1},{minDelta:0},{consecutive:1},{alpha:0},{clip:100},{warmupDays:0},{minDays:9},{maxAgeDays:365},{cloud:'not-supported'}])assert.throws(()=>normalizeVolumeRule(rule));
});
test('bucket identity is scoped and canonical, counts are queries rather than answer hits',()=>{
 assert.equal(normalizeSecurityVolumeBucket(bucket()).queries,100);
 for(const scope of [{kind:'client',id:'host.fixture'},{kind:'client',id:'::ffff:192.0.2.1'},{kind:'device',id:'invented'},{kind:'instance',id:'other'},{kind:'segment',id:'<img src=x>'}])assert.throws(()=>normalizeSecurityVolumeBucket(bucket(NOW,100,{scope})));
 for(const patch of [{fromMs:NOW+1},{toMs:NOW+WIDTH*2},{queries:-1},{blocked:101},{nxdomain:Infinity},{coverage:'complete'},{collector:'unknown'},{closed:'yes'},{destinations:['invented']}])assert.throws(()=>normalizeSecurityVolumeBucket({...bucket(),...patch}));
 assert.equal(normalizeSecurityVolumeBucket(bucket(NOW,100,{blocked:null,nxdomain:null})).blocked,null);
});
test('new clients and insufficient age, sample counts or distinct days stay learning',()=>{
 const fresh=assess(bucket(NOW,1000));assert.equal(fresh.state,'learning');assert.equal(fresh.expected,null);assert.equal(fresh.severity,null);
 const first=learn(bucket(START),null).state;assert.equal(assess(bucket(START+WIDTH,1000),first).state,'learning');
 const s=mature();assert.equal(assess(bucket(NOW,100),{...s,samples:2,days:[s.days[0],s.days.at(-1)]}).state,'learning');assert.equal(assess(bucket(NOW,100),{...s,days:[s.days.at(-1)]}).state,'learning');
});
test('normal traffic has explained expected/observed and never trains a mature candidate',()=>{
 const s=mature(),before=JSON.stringify(s),normal=assess(bucket(),s);assert.equal(normal.state,'observed');assert.equal(normal.expected,100);assert.equal(normal.delta,0);assert.equal(normal.baselineCoverage.completeTraffic,false);assert.equal(normal.expectedKind,'ewma-estimate');
 const candidate=assess(bucket(NOW,300),s);assert.equal(candidate.state,'watch');assert.equal(candidate.delta,200);assert.equal(candidate.ratio,3);assert.equal(learn(bucket(NOW,300),s).trained,false);assert.equal(JSON.stringify(s),before);
});
test('isolated spikes reset; two consecutive closed windows produce only Medium',()=>{
 const s=mature(),first=assess(bucket(NOW,400),s),normal=assess(bucket(NOW+WIDTH),s,{previous:first}),next=assess(bucket(NOW+2*WIDTH,400),s,{previous:normal});
 assert.equal(first.state,'watch');assert.equal(normal.streak,0);assert.equal(next.state,'watch');
 const alert=assess(bucket(NOW+WIDTH,400),s,{previous:first});assert.equal(alert.state,'anomalous');assert.equal(alert.streak,2);assert.equal(alert.severity,'medium');assert.equal(alert.reason,'persistent-volume-increase');
});
test('zero expected is handled without infinity and both ratio and absolute thresholds matter',()=>{
 const zero=mature({queries:0}),first=assess(bucket(NOW,99),zero);assert.equal(first.state,'observed');
 const candidate=assess(bucket(NOW,100),zero);assert.equal(candidate.state,'watch');assert.equal(candidate.ratio,null);assert.equal(candidate.delta,100);
 assert.equal(assess(bucket(NOW+WIDTH,100),zero,{previous:candidate}).state,'anomalous');
 assert.equal(assess(bucket(NOW,299),mature()).candidate,false);
 assert.equal(assess(bucket(NOW,30),mature({queries:1})).candidate,false);
});
test('gaps, offline, degraded, open buckets and backfill never train or create alerts',()=>{
 const s=mature();for(const [patch,state]of [[{coverage:'gapped'},'gap'],[{coverage:'unknown'},'gap'],[{collector:'offline'},'gap'],[{collector:'degraded'},'delayed'],[{closed:false},'delayed'],[{acquisition:'backfill'},'backfill']]){
  const b=bucket(NOW,1000,patch),result=assess(b,s);assert.equal(result.state,state);assert.equal(result.candidate,false);assert.equal(result.expected,null);assert.equal(learn(b,s).trained,false);
  assert.equal(assess(bucket(NOW+WIDTH,1000),s,{previous:result}).state,'watch');
 }
 assert.equal(learn(bucket(),s,{unresolved:true}).trained,false);assert.equal(assess(bucket(NOW,1000),s,{unresolved:true}).state,'delayed');
});
test('missing intervals, different clients and changed rules cannot join a candidate streak',()=>{
 const s=mature(),first=assess(bucket(NOW,400),s);assert.equal(assess(bucket(NOW+2*WIDTH,400),s,{previous:first}).streak,1);
 assert.throws(()=>assess(bucket(NOW+WIDTH,400),s,{previous:{...first,scope:{kind:'client',id:'192.0.2.2'}}}),/invalid-previous/);
 assert.throws(()=>assess(bucket(NOW+WIDTH,400),s,{previous:{...first,ruleKey:'other'}}),/invalid-previous/);
 assert.throws(()=>assess(bucket(NOW,400),s,{rule:{factor:4}}),/invalid-baseline/);
});
test('hour boundaries use distinct homogeneous baselines while consecutive evidence can cross the boundary',()=>{
 const nine=mature(),ten=mature({offset:3600000}),first=assess(bucket(NOW+55*60000,400),nine),second=assess(bucket(NOW+3600000,400),ten,{previous:first});
 assert.equal(second.state,'anomalous');assert.throws(()=>assess(bucket(NOW+3600000,400),nine),/invalid-baseline/);
 const saturday=START+12*DAY;assert.throws(()=>assess(bucket(saturday),nine),/invalid-baseline/);assert.equal(assess(bucket(saturday),null).state,'learning');
});
test('observed source scopes never imply permanent devices, SNAT attribution or hidden VLANs',()=>{
 for(const scope of [{kind:'instance',id:'fixture'},{kind:'segment',id:'lan',revision:1},{kind:'client',id:'192.0.2.1'}]){
  const s=mature({scope}),result=assess(bucket(NOW,400,{scope}),s);assert.deepEqual(result.scope,scope);assert(!Object.hasOwn(result,'device'));assert(!Object.hasOwn(result,'mac'));assert.equal(result.severity,null);
 }
 assert.throws(()=>assess(bucket(NOW,100,{scope:{kind:'client',id:'192.0.2.2'}}),mature()),/invalid-baseline/);
});
test('learning replay is idempotent and older/conflicting samples refuse rather than retrain',()=>{
 const original=bucket(START+WIDTH),saved=learn(original).state;assert.equal(learn(original,saved).reason,'duplicate');
 assert.throws(()=>learn(bucket(START+WIDTH,101),saved),/sample-conflict/);assert.throws(()=>learn(bucket(START),saved),/out-of-order/);
 const restored=JSON.parse(JSON.stringify(mature()));assert.deepEqual(assess(bucket(),restored),assess(bucket(),mature()));assert.equal(assess(bucket(NOW,400),null).state,'learning');
});
test('robust warmup clips isolated large samples and keeps compact immutable state',()=>{
 let s=null;for(let i=0;i<4;i++)s=learn(bucket(START+i*WIDTH,100),s).state;
 const updated=learn(bucket(START+4*WIDTH,1000000),s).state;assert(updated.mean<200);assert.equal(s.mean,100);assert(Object.isFrozen(updated.days));assert(Buffer.byteLength(JSON.stringify(updated))<4096);
});
test('stale baselines restart in learning and old distinct days do not count as recent coverage',()=>{
 const s=mature(),later=NOW+42*DAY,result=assess(bucket(later,1000),s);assert.equal(result.state,'learning');assert.equal(result.baselineCoverage.distinctDays,0);
 const updated=learn(bucket(later,1000),s);assert.equal(updated.reason,'stale-baseline-restarted');assert.equal(updated.state.samples,1);assert.equal(updated.state.firstMs,later);
});
test('invalid/corrupt baseline, nonfinite evidence and forged previous records are refused',()=>{
 const s=mature();for(const patch of [{version:2},{mean:Infinity},{deviation:-1},{samples:0},{days:[]},{days:[1,1]},{lastMs:NOW+WIDTH},{context:'other'}])assert.throws(()=>assess(bucket(),{...s,...patch}));
 assert.throws(()=>assess(bucket(NOW,1000),{...s,mean:1e-320}),/number-budget/);
 const first=assess(bucket(NOW,400),s);assert.throws(()=>assess(bucket(NOW+WIDTH,400),s,{previous:{...first,candidate:false}}),/invalid-previous/);
});
