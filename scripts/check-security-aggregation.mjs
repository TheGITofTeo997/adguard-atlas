import test from 'node:test';
import assert from 'node:assert/strict';
import {SecurityAggregationBucket as Bucket,SECURITY_AGGREGATION_LIMITS as L} from '../server/security-aggregation.js';
import {assessSecurityVolume,learnSecurityVolume} from '../server/security-volume.js';
const START=Date.UTC(2026,11,7,9),WIDTH=300000;
const assignment=(revision=1,id='lan')=>({version:1,revision,scope:'prepared-observed-source',segmentId:id,status:'assigned',reason:'configured-cidr',name:'LAN',color:'#123456'});
const event=(id,patch={})=>({id,timestampMs:START+1000,mode:'live',client:'192.0.2.1',assignment:assignment(),domain:'fixture.example',recordType:'A',status:'NOERROR',filteringKnown:true,filtered:false,...patch});
const create=options=>new Bucket({instance:'fixture',fromMs:START,...options});
const options={coverage:'observed',collector:'ready',closed:true};
const find=(b,kind,id)=>b.buckets(options).find(r=>r.bucket.scope.kind===kind&&(id===undefined||r.bucket.scope.id===id));
const copy=v=>JSON.parse(JSON.stringify(v));

test('default buckets never certify coverage, closed state or zero activity on their own',()=>{
 const b=create(),result=b.buckets()[0];assert.equal(result.bucket.coverage,'unknown');assert.equal(result.bucket.collector,'degraded');assert.equal(result.bucket.closed,false);assert.equal(assessSecurityVolume(result.bucket).state,'delayed');
 assert.throws(()=>create({fromMs:START+1}));assert.throws(()=>create({bucketMinutes:7}));
});
test('one query contributes once per instance/client/prepared segment, duplicate answer callbacks cannot multiply it',()=>{
 const b=create();assert.deepEqual(b.record([event(1),event(1),event(1)]),{accepted:1,duplicates:2,ignored:0});
 assert.equal(find(b,'instance').bucket.queries,1);assert.equal(find(b,'client').bucket.queries,1);assert.equal(find(b,'segment').bucket.queries,1);assert.equal(b.checkpoint().receipts.length,1);
 assert.equal(find(b,'segment').bucket.scope.revision,1);assert.equal(find(b,'instance').evidence.newDestinations.queries,null);
});
test('canonical mapped IPs share a scope; unsupported names/MACs stay instance-only and are not retained',()=>{
 const b=create();b.record([event(1,{client:'::ffff:192.0.2.1'}),event(2),event(3,{client:'host.fixture',assignment:null}),event(4,{client:'aa:bb:cc:dd:ee:ff',assignment:null})]);
 assert.equal(find(b,'client').bucket.queries,2);assert.equal(find(b,'instance').bucket.queries,4);assert.equal(b.checkpoint().unassociableSources,2);assert.equal(b.checkpoint().unavailableSegments,2);
 const saved=JSON.stringify(b.checkpoint());assert(!saved.includes('host.fixture'));assert(!saved.includes('aa:bb:cc'));assert(!saved.includes('fixture.example'));assert(!saved.includes('LAN'));
});
test('missing segment evidence is separate from known Unassigned and segment revisions never mix',()=>{
 const b=create(),unassigned={version:1,revision:1,scope:'prepared-observed-source',segmentId:null,status:'unassigned',reason:'no-matching-cidr',name:'Unassigned',color:'#64748b'};
 b.record([event(1),event(2,{assignment:assignment(2)}),event(3,{assignment:unassigned}),event(4,{assignment:null}),event(5,{assignment:{...unassigned,reason:'invalid-address'}})]);
 const segments=b.buckets(options).filter(r=>r.bucket.scope.kind==='segment');assert.equal(segments.length,3);assert(segments.every(r=>r.bucket.queries===1));assert.equal(b.checkpoint().unavailableSegments,2);
 const s1=find(b,'segment','lan').bucket,s2=segments.find(r=>r.bucket.scope.revision===2).bucket,state=learnSecurityVolume({...s1,fromMs:START,toMs:START+WIDTH}).state;
 assert.throws(()=>assessSecurityVolume({...s2,fromMs:START+WIDTH,toMs:START+2*WIDTH},state),/invalid-baseline/);
});
test('filtering and RCODE unknowns remain unknown ratios, while observed blocked and NX counts stay available',()=>{
 const b=create();b.record([event(1,{filtered:true,status:'NXDOMAIN'}),event(2,{filteringKnown:false,filtered:true,status:null}),event(3,{recordType:'TYPE65280',domain:null})]);
 const {bucket,evidence}=find(b,'instance');assert.equal(bucket.queries,3);assert.equal(bucket.blocked,null);assert.equal(bucket.nxdomain,null);assert.equal(evidence.blockedObserved,1);assert.equal(evidence.nxdomainObserved,1);assert.equal(evidence.unknownFiltering,1);assert.equal(evidence.unknownStatus,1);assert.equal(evidence.recordTypes.OTHER,1);assert.equal(evidence.distinctDomains.unknownQueries,1);assert.equal(evidence.distinctDomains.state,'partial-estimate');
});
test('domain sketch deduplicates normalized/root/IDN names and preserves estimates, never raw qnames',()=>{
 const b=create();b.record([event(1,{domain:'BÜCHER.Example.'}),event(2,{domain:'xn--bcher-kva.example'}),event(3,{domain:'.'})]);
 const measure=find(b,'instance').evidence.distinctDomains;assert.equal(measure.estimate,2);assert.equal(measure.method,'sha256-hll-256');assert.equal(b.checkpoint().rows[0].registers.length,512);
 const many=create();for(let i=0;i<1000;i+=32)many.record(Array.from({length:Math.min(32,1000-i)},(_,j)=>event(i+j+1,{domain:'d'+(i+j)+'.example'})));
 const estimate=find(many,'instance').evidence.distinctDomains;assert(estimate.estimate>800&&estimate.estimate<1200);assert.equal(estimate.state,'estimate');assert(!JSON.stringify(many.checkpoint()).includes('d999.example'));
});
test('live/backfill streams are separated and no historical bucket can alert or train',()=>{
 const live=create();assert.equal(live.record([event(1,{mode:'backfill'})]).ignored,1);assert.equal(find(live,'instance').bucket.queries,0);
 const historical=create({mode:'backfill'});historical.record([event(1,{mode:'backfill'})]);const b=find(historical,'instance').bucket;assert.equal(assessSecurityVolume(b).state,'backfill');assert.equal(learnSecurityVolume(b).trained,false);
});
test('range, invalid facts or admission budget failure invalidate the entire bucket rather than a prefix',()=>{
 for(const patch of [{timestampMs:START+WIDTH},{id:0},{domain:'bad name'},{recordType:'<script>'},{filteringKnown:true,filtered:null},{assignment:{...assignment(),scope:'invented'}},{client:'host.fixture',assignment:assignment()}]){
  const b=create();b.record([event(1)]);assert.throws(()=>b.record([event(2,patch)]));assert.equal(b.incomplete,true);assert.throws(()=>b.buckets(options),/incomplete/);
 }
 const b=create();assert.throws(()=>b.record(Array.from({length:33},(_,i)=>event(i+1))),/batch-budget/);assert.throws(()=>b.buckets(options),/incomplete/);
});
test('client cardinality cap refuses N+1 without evicting scopes or presenting an exact prefix',()=>{
 const b=create();for(let i=0;i<L.clients;i+=32)b.record(Array.from({length:32},(_,j)=>event(i+j+1,{client:'10.0.0.'+(i+j)})));
 assert.equal(b.clients,128);assert.throws(()=>b.record([event(129,{client:'10.0.1.1'})]),/scope-budget/);assert.throws(()=>b.buckets(options),/incomplete/);assert.equal(b.checkpoint().rows.length,130);
});
test('segment revision cardinality cap and fragmented receipts stay bounded',()=>{
 const b=create();for(let i=0;i<64;i+=32)b.record(Array.from({length:32},(_,j)=>event(i+j+1,{assignment:assignment(i+j)})));
 assert.throws(()=>b.record([event(65,{assignment:assignment(64)})]),/scope-budget/);
 const fragmented=create();for(let i=0;i<2048;i+=32)fragmented.record(Array.from({length:32},(_,j)=>event((i+j)*2+1)));assert.equal(fragmented.receipts.length,2048);assert.throws(()=>fragmented.record([event(4097)]),/receipt-budget/);assert(fragmented.incomplete);
});
test('checkpoint roundtrip preserves receipts/sketches and resumed increments equal uninterrupted reduction',()=>{
 const direct=create();direct.record([event(1),event(3,{domain:'other.example'}),event(2,{filtered:true})]);
 const resumed=Bucket.restore(copy(direct.checkpoint()));assert.deepEqual(resumed.buckets(options),direct.buckets(options));
 const more=[event(3),event(4,{client:'192.0.2.2',domain:'last.example',assignment:assignment(2)})];assert.deepEqual(resumed.record(more),direct.record(more));assert.deepEqual(resumed.checkpoint(),direct.checkpoint());assert.deepEqual(resumed.buckets(options),direct.buckets(options));
 const leaked=direct.checkpoint();leaked.rows[0].types[0]=999;assert.notEqual(direct.checkpoint().rows[0].types[0],999);
});
test('corrupt counters, receipts, registers, scopes and incompatible versions are refused on restore',()=>{
 const b=create();b.record([event(1)]);const good=b.checkpoint();
 for(const mutate of [s=>s.version=2,s=>s.receipts=[],s=>s.rows[0].queries=2,s=>s.rows[0].registers='x',s=>s.rows[1].scope.id='host.fixture',s=>s.rows[1].unknownFiltering=2,s=>s.rows[1].blockedObserved=1,s=>s.rows[1].registers='3a'+s.rows[1].registers.slice(2),s=>s.unassociableSources=1,s=>s.rows[1].scope={kind:'client',id:'::ffff:192.0.2.1'},s=>s.rows.push(copy(s.rows[1]))]){const bad=copy(good);mutate(bad);assert.throws(()=>Bucket.restore(bad));}
 b.markIncomplete();const restored=Bucket.restore(b.checkpoint());assert.throws(()=>restored.buckets(options),/incomplete/);
});
test('HLL remains useful at default profile cardinality and event cap N+1 refuses an exact prefix',()=>{
 const b=create();for(let i=0;i<30000;i+=32)b.record(Array.from({length:Math.min(32,30000-i)},(_,j)=>event(i+j+1,{domain:'unique'+(i+j)+'.example'})));
 assert.equal(find(b,'instance').bucket.queries,30000);const measure=find(b,'instance').evidence.distinctDomains;assert.equal(measure.state,'estimate');assert(measure.estimate>24000&&measure.estimate<=30000);assert.equal(measure.relativeStandardError,0.065);assert(Buffer.byteLength(JSON.stringify(b.checkpoint()))<L.checkpointBytes);
 for(let i=30000;i<L.events;i+=32)b.record(Array.from({length:Math.min(32,L.events-i)},(_,j)=>event(i+j+1)));assert.equal(find(b,'instance').bucket.queries,L.events);assert.throws(()=>b.record([event(L.events+1)]),/event-budget/);assert.throws(()=>b.buckets(options),/incomplete/);
 // This is a functional count fixture, not a sustained QPS or hardware performance measurement.
});
