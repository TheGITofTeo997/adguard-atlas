import test from 'node:test';
import assert from 'node:assert/strict';
import {SecurityAggregationBucket} from '../server/security-aggregation.js';
import {updateBehaviorProfile as update} from '../server/security-behavior.js';

const start = Date.UTC(2026,0,5,9), day = 86400000, width = 300000;
function sample(fromMs, n=10, type='A', domain='sample.example') {
  const b = new SecurityAggregationBucket({instance:'fixture', fromMs});
  for (let i=0; i<n; i+=32) {
    b.record(Array.from({length:Math.min(32,n-i)}, (_,j) => ({
      id:i+j+1, timestampMs:fromMs+1000, mode:'live', client:'192.0.2.1', assignment:null,
      domain, recordType:type, status:'NOERROR', filteringKnown:true, filtered:false
    })));
  }
  return b.buckets({closed:true, coverage:'observed', collector:'ready'}).find(r=>r.bucket.scope.kind==='client');
}
const options = {epoch:1};
function mature() {
  let state=null;
  for (let d=0; d<3; d++) for (let i=0; i<8; i++) {
    const result=update(sample(start+d*day+i*width),state,options);
    assert(result.trained);
    state=JSON.parse(JSON.stringify(result.state));
  }
  return state;
}
const current=start+7*day;
test('client mix changes at equal volume use pre-learning shares and bounded HLL evidence',()=>{
  const base=mature(),record=sample(current,10,'TXT'),r=update(record,base,options);
  assert.equal(r.volume.state,'observed');
  assert.equal(r.evidence.recordTypes.TXT.deltaShare,1);
  assert.equal(r.evidence.recordTypes.A.deltaShare,-1);
  assert.equal(r.evidence.domains.observedEstimate,1);
  assert.equal(r.state.volume.samples,25);
  assert.equal(base.volume.samples,24);
  assert(Buffer.byteLength(JSON.stringify(r.state))<=4096);
  assert(!JSON.stringify(r.state).includes('sample.example'));
  assert.equal(update(record,r.state,options).reason,'duplicate');
  assert.throws(()=>update(sample(current),r.state,options),/conflict/);
  const reset=update(record,r.state,{epoch:2});
  assert.equal(reset.state.volume.samples,1);
  assert.equal(reset.evidence.recordTypes.A.expectedShare,null);
  assert.throws(()=>update(record,reset.state,options));
});
test('gaps, partial inputs, unresolved incidents and volume candidates freeze the whole profile',()=>{
  const base=mature(),record=sample(current);
  for(const patch of [{closed:false},{collector:'offline'},{coverage:'gapped'},{acquisition:'backfill'}]){
    const r=update({...record,bucket:{...record.bucket,...patch}},base,options);
    assert.equal(r.state,base);
    assert.equal(r.evidence,null);
  }
  for(const partial of [sample(current,10,null),sample(current,10,'A',null)]){
    assert.equal(update(partial,base,options).reason,'incomplete-composition');
  }
  assert.equal(update(record,base,{epoch:1,unresolved:true}).trained,false);
  const spike=update(sample(current,200),base,options);
  assert(spike.volume.candidate);
  assert.equal(spike.state,base);
});
test('scope, context and histogram integrity are checked before accepting evidence',()=>{
  const base=mature(),r=sample(current);
  for(const patch of [{scope:{kind:'client',id:'192.0.2.2'}},{fromMs:current+3600000,toMs:current+3600000+width}]){
    assert.throws(()=>update({...r,bucket:{...r.bucket,...patch}},base,options));
  }
  for(const bad of [{...base,expected:[]},{...base,last:[NaN]}, {...base,epoch:0}])
    assert.throws(()=>update(r,bad,options));
  const sparse=structuredClone(base);
  delete sparse.expected[1];
  assert.throws(()=>update(r,sparse,options));
  assert.throws(()=>update(r,base,{epoch:1,unresolved:1}));
  r.evidence.recordTypes.A++;
  assert.throws(()=>update(r,base,options));
});
