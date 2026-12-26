import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../server/store.js';
import { NetworkSegmentSettings } from '../server/network-segment-settings.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalObservedAddress as address, canonicalSegmentCidr as cidr, compileSegmentConfig as compile, SEGMENT_LIMITS } from '../server/network-segments.js';
const segment = (id, cidrs, extra = {}) => ({ id, name: id, cidrs, ...extra });
const config = segments => ({ version: 1, segments });
const error = (action, code) => assert.throws(action, e => e.code === code);

test('empty config is explicit Unassigned, no default network or device inference', () => {
 const model = compile(config([]));
 assert.deepEqual(model.config, config([]));
 for (const ip of ['192.168.10.1', '2001:db8::1', '10.0.0.1']) {
  const result = model.classify(ip); assert.equal(result.status, 'unassigned'); assert.equal(result.segmentId, null);
  assert.equal(result.reason, 'no-matching-cidr'); assert.equal(result.identityScope, 'observed-address-only');
 }
 assert.equal(model.classify(null).reason, 'missing-address'); assert.equal(model.classify('').reason, 'missing-address');
 assert.equal(model.classify('router.local').reason, 'invalid-address');
});
test('strict IP parsing and RFC5952 first-longest-zero-run canonicalization', () => {
 for (const value of ['192.168.001.1',' 10.0.0.1','10.0.0.1:53','[::1]','fe80::1%eth0','host','1.2.3','1.2.3.256','::g',{},null]) assert.equal(address(value),null);
 for (const [input, output] of [['2001:0DB8:0000:0000:0001:0000:0000:0001','2001:db8::1:0:0:1'],['0:0:0:0:0:0:0:0','::'],['0:0:0:0:0:0:0:1','::1'],['2001:db8:0:1:0:1:0:1','2001:db8:0:1:0:1:0:1'],['2001:db8:1:0:0:0:0:0','2001:db8:1::']]) assert.equal(address(input).address, output);
});
test('host bits normalize in IPv4 and IPv6; boundary prefixes /0 /32 /128', () => {
 assert.equal(cidr('192.168.12.199/24'),'192.168.12.0/24');assert.equal(cidr('255.255.255.255/0'),'0.0.0.0/0');
 assert.equal(cidr('10.0.0.1/32'),'10.0.0.1/32');assert.equal(cidr('2001:db8:abcd:1234:ffff::1/65'),'2001:db8:abcd:1234:8000::/65');
 assert.equal(cidr('2001:db8::abcd/0'),'::/0');assert.equal(cidr('::1/128'),'::1/128');
 for (const input of ['10.0.0.1','10.0.0.1/33','::/129','::/-1','::/01','::/1.0','::/','::/64/1','fe80::1%x/64',null]) error(()=>cidr(input),'invalid-segment-cidr');
});
test('longest prefix dominates explicit priority; same-prefix overlap uses priority', () => {
 const model=compile(config([segment('all',['0.0.0.0/0'],{priority:1000}),segment('lan',['10.0.0.0/8']),segment('specific',['10.5.0.0/16'],{priority:-1000}),segment('host',['10.5.6.7/32']),segment('override',['10.5.6.7/32'],{priority:1})]));
 assert.equal(model.classify('10.5.6.7').segmentId,'override');assert.equal(model.classify('10.5.6.8').segmentId,'specific');
 assert.equal(model.classify('10.6.6.7').segmentId,'lan');assert.equal(model.classify('192.0.2.1').segmentId,'all');
 assert.equal(model.classify('::1').segmentId,null);
});
test('IPv4 range endpoints and outside values, IPv6 arbitrary-bit boundaries', () => {
 const model=compile(config([segment('v4',['192.0.2.128/25']),segment('v6',['2001:db8:abcd:1234:8000::/65'])]));
 for(const ip of ['192.0.2.128','192.0.2.255']) assert.equal(model.classify(ip).segmentId,'v4');
 for(const ip of ['192.0.2.127','192.0.3.0']) assert.equal(model.classify(ip).segmentId,null);
 for(const ip of ['2001:db8:abcd:1234:8000::','2001:db8:abcd:1234:ffff:ffff:ffff:ffff']) assert.equal(model.classify(ip).segmentId,'v6');
 for(const ip of ['2001:db8:abcd:1234:7fff:ffff:ffff:ffff','2001:db8:abcd:1235::']) assert.equal(model.classify(ip).segmentId,null);
});
test('mapped IPv6 collapses to IPv4 identity and conflict namespace; NAT64 stays IPv6', () => {
 const model=compile(config([segment('v4',['::ffff:192.0.2.129/120']),segment('nat64',['64:ff9b::/96'])]));
 assert.equal(model.config.segments[0].cidrs[0],'192.0.2.0/24');
 for(const ip of ['192.0.2.42','::ffff:192.0.2.42','::ffff:c000:22a']) {
  assert.equal(model.classify(ip).segmentId,'v4');assert.equal(model.classify(ip).address,'192.0.2.42');assert.equal(model.classify(ip).family,4);
 }
 assert.equal(model.classify('64:ff9b::192.0.2.42').segmentId,'nat64');assert.equal(model.classify('::192.0.2.42').segmentId,null);
 error(()=>compile(config([segment('a',['192.0.2.0/24']),segment('b',['::ffff:c000:201/120'])])),'ambiguous-segment-cidr');
 for(const input of ['::ffff:0:0/95','::ffff:1.2.3.4/129'])error(()=>cidr(input),'invalid-mapped-segment-prefix');
});
test('IPv6 longest-prefix, deterministic reversed configuration order and family isolation', () => {
 const items=[segment('all',['::/0']),segment('ula',['fc00::/7']),segment('narrow',['fd12:3456:789a::/48']),segment('host',['fd12:3456:789a::1/128'])];
 const a=compile(config(items)),b=compile(config([...items].reverse()));
 for(const [ip,id]of [['fd12:3456:789a::1','host'],['fd12:3456:789a:ffff::','narrow'],['fc00::1','ula'],['2001:db8::1','all'],['192.0.2.1',null]]) {
  assert.equal(a.classify(ip).segmentId,id);assert.deepEqual(a.classify(ip),b.classify(ip));
 }
});
test('ambiguous identical prefixes refused, distinct prefixes allowed, duplicates within a segment refused', () => {
 error(()=>compile(config([segment('a',['10.0.0.1/8']),segment('b',['10.2.3.4/8'])])),'ambiguous-segment-cidr');
 error(()=>compile(config([segment('a',['2001:db8::/32','2001:db8:1::/32'])])),'duplicate-segment-cidr');
 assert.equal(compile(config([segment('a',['10.0.0.0/8']),segment('b',['10.0.0.0/9'])])).classify('10.1.1.1').segmentId,'b');
});
test('config fields, stable IDs, appearance and optional VLAN validated without topology assumptions', () => {
 const raw=config([segment('guest',['192.0.2.123/24'],{name:' Guest ',vlanId:4094,color:'#AbCdEf',icon:'guest',priority:-5})]);
 const model=compile(raw);assert.deepEqual(model.config.segments[0],{id:'guest',name:'Guest',cidrs:['192.0.2.0/24'],vlanId:4094,color:'#abcdef',icon:'guest',priority:-5});
 for(const vlanId of [0,4095,-1,1.5,'10'])error(()=>compile(config([segment('x',['::/0'],{vlanId})])),'invalid-segment-vlan');
 for(const priority of [null,'1',1001,-1001,NaN])error(()=>compile(config([segment('x',['::/0'],{priority})])),'invalid-segment-priority');
 for(const extra of [{color:'red'},{color:null},{icon:'<svg>'},{icon:null}])error(()=>compile(config([segment('x',['::/0'],extra)])),'invalid-segment-appearance');
 assert.equal(compile(config([segment('x',['::/0'])])).config.segments[0].vlanId,null);
});
test('reject malformed, unknown fields, prototype objects, reserved and duplicate IDs', () => {
 for(const input of [null,[],{version:2,segments:[]},{version:1,segments:[],extra:true}])assert.throws(()=>compile(input));
 for(const id of ['','unassigned','Unassigned','space id','x'.repeat(49),'__proto__'])error(()=>compile(config([segment(id,['::/0'])])),'invalid-segment-id');
 error(()=>compile(config([segment('same',['::/0']),segment('same',['0.0.0.0/0'])])),'invalid-segment-id');
 error(()=>compile(config([segment('a',['::/0'],{mac:'guessed'})])),'invalid-segment-config');
 error(()=>compile(Object.create({version:1,segments:[]})),'invalid-segment-config');
 error(()=>compile(JSON.parse('{"version":1,"segments":[],"__proto__":{}}')),'invalid-segment-config');
 for(const name of ['', 'x'.repeat(65),'router\nname','router\u202ename'])error(()=>compile(config([segment('x',['::/0'],{name})])),'invalid-segment-text');
});
test('bounded config rejects whole input at segment, per-segment, CIDR total and byte caps', () => {
 error(()=>compile(config(Array.from({length:65},(_,i)=>segment('s'+i,['10.0.0.0/8'],{priority:i})))),'segment-config-budget');
 error(()=>compile(config([segment('s',Array.from({length:17},(_,i)=>'10.0.0.'+i+'/32'))])),'segment-cidr-budget');
 const items=Array.from({length:17},(_,i)=>segment('s'+i,Array.from({length:16},(_,j)=>'10.0.'+i+'.'+j+'/32')));
 error(()=>compile(config(items)),'segment-cidr-budget');
 const wide=config(Array.from({length:64},(_,i)=>segment('s'+i,['10.0.0.0/8'],{priority:i,name:'🛰'.repeat(32)})));
 // Raw byte budget is checked before any prefix compilation.
 wide.padding='x'.repeat(SEGMENT_LIMITS.bytes);error(()=>compile(wide),'invalid-segment-config');
 const oversize=config([segment('x',['::/0'],{name:'🛰'.repeat(SEGMENT_LIMITS.bytes)})]);error(()=>compile(oversize),'segment-config-budget');
 error(()=>compile(config([segment('x',[])])),'segment-cidr-budget');
});
test('normalization is immutable, caller mutation cannot change matching; stable ID survives rename', () => {
 const input=config([segment('stable',['10.0.0.0/8'])]), model=compile(input);input.segments[0].cidrs[0]='0.0.0.0/0';input.segments.length=0;
 assert.equal(model.classify('192.0.2.1').segmentId,null);assert.equal(model.classify('10.1.2.3').segmentId,'stable');
 assert.throws(()=>model.config.segments[0].cidrs.push('::/0'),TypeError);assert.throws(()=>{model.config.segments[0].name='changed';},TypeError);
 const renamed=compile(config([segment('stable',['10.0.0.0/8'],{name:'New label'})]));assert.equal(renamed.classify('10.1.2.3').segmentId,'stable');
 assert.deepEqual(compile(JSON.parse(JSON.stringify(model.config))).config,model.config);
});
test('maximum config deterministic differential IPv4 classification against numeric interval reference', () => {
 const items=Array.from({length:64},(_,i)=>segment('s'+i,Array.from({length:4},(_,j)=>(i*4+j)+'.0.0.0/8'))), model=compile(config(items));
 assert.equal(model.config.segments.length,64);assert.equal(model.config.segments.reduce((n,s)=>n+s.cidrs.length,0),256);
 for(let i=0;i<4096;i++) {const octet=(i*73+19)%256,ip=octet+'.'+(i%256)+'.'+((i*3)%256)+'.'+((i*7)%256);assert.equal(model.classify(ip).segmentId,'s'+Math.floor(octet/4));}
});
test('differential IPv6 arbitrary prefixes with independent hexadecimal startsWith reference', () => {
 // /4-aligned fixture uses an independent string oracle instead of the model mask.
 const items=[segment('default',['::/0']),...Array.from({length:15},(_,i)=>segment('s'+i,[(i+1).toString(16)+'000::/4']))];
 const model=compile(config(items));
 for(let i=0;i<1024;i++) {const h=((i*73)%65536).toString(16).padStart(4,'0'),ip=h+':1234:5678:9abc:def0:1234:5678:9abc',leading=parseInt(h[0],16);assert.equal(model.classify(ip).segmentId,leading?'s'+(leading-1):'default');}
});
test('shared source is classified only as its observed address, no hidden VLAN, MAC or devices', () => {
 const model=compile(config([segment('gateway',['192.0.2.1/32'])]));const first=model.classify('192.0.2.1');
 assert.deepEqual(first,model.classify('192.0.2.1'));
 assert.deepEqual(Object.keys(first).sort(),['address','family','identityScope','matchedCidr','reason','segmentId','status'].sort());
 assert.equal(first.identityScope,'observed-address-only');
});

test('CRUD commits revisions and stable IDs; stale editors cannot overwrite or delete new config', () => {
 const store=createStore(null), settings=new NetworkSegmentSettings(store);
 assert.equal(store.data.networkSegments,undefined);assert.equal(settings.snapshot().revision,0);
 settings.create(segment('a',['10.0.0.0/8']),0);settings.create(segment('b',['2001:db8::/32']),1);
 error(()=>settings.update('a',{name:'stale'},1),'segment-revision-conflict');error(()=>settings.remove('b',1),'segment-revision-conflict');
 settings.update('a',{name:'Renamed',color:'#AABBCC',vlanId:10},2);
 assert.equal(settings.snapshot().config.segments[0].name,'Renamed');assert.equal(settings.classify('10.1.1.1').segmentId,'a');
 settings.remove('a',3);assert.equal(settings.classify('10.1.1.1').status,'unassigned');assert.equal(settings.snapshot().revision,4);
 settings.replace(config([]),4);assert.equal(settings.snapshot().revision,5);
 error(()=>settings.remove('missing',5),'segment-not-found');error(()=>settings.update('missing',{},5),'segment-not-found');
 for(const revision of ['5',null,-1])error(()=>settings.replace(config([]),revision),'segment-revision-conflict');
 assert.equal(settings.snapshot().revision,5);
});
test('CRUD whole-proposal validation and persistence failure preserve last committed model', () => {
 const store=createStore(null),settings=new NetworkSegmentSettings(store);settings.create(segment('a',['10.0.0.0/8']),0);
 const previous=settings.snapshot(),stored=structuredClone(store.data);
 error(()=>settings.create(segment('b',['10.0.0.0/8']),1),'ambiguous-segment-cidr');
 error(()=>settings.update('a',{id:'renamed'},1),'invalid-segment-patch');error(()=>settings.update('a',{name:null},1),'invalid-segment-text');
 assert.deepEqual(settings.snapshot(),previous);assert.deepEqual(store.data,stored);
 store.update=()=>{throw new Error('fixture-write-failed');};assert.throws(()=>settings.remove('a',1),/fixture-write-failed/);
 assert.deepEqual(settings.snapshot(),previous);assert.equal(settings.classify('10.1.1.1').segmentId,'a');assert.deepEqual(store.data,stored);
});
test('actual settings file persists across restart and preserves authentication, Homepage and resources', t => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-segment-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true}));
 const store=createStore(dir);const protectedState={twofa:{secret:'synthetic-fixture'},sessionSecret:'a'.repeat(64),homepage:{token:'fixture-only'},resources:{revision:7,selection:{profile:'eco'}}};
 store.update(protectedState);const settings=new NetworkSegmentSettings(store);settings.create(segment('v6',['fd12:3456::/32']),0);
 const reopened=createStore(dir),restored=new NetworkSegmentSettings(reopened);
 assert.equal(restored.snapshot().revision,1);assert.equal(restored.classify('fd12:3456:789a::1').segmentId,'v6');
 for(const [key,value]of Object.entries(protectedState))assert.deepEqual(reopened.data[key],value);
 restored.update('v6',{name:'Updated'},1);const again=new NetworkSegmentSettings(createStore(dir));assert.equal(again.snapshot().config.segments[0].name,'Updated');
 assert.deepEqual(fs.readdirSync(dir),['atlas.json']);
});
test('invalid persisted config is refused instead of replacing it with empty classifications', () => {
 for(const networkSegments of [null,[],{revision:-1,config:config([])},{revision:0,config:config([]),extra:1},{revision:0,config:{version:2,segments:[]}}]) {
  const store=createStore(null);store.update({networkSegments});assert.throws(()=>new NetworkSegmentSettings(store));assert.deepEqual(store.data.networkSegments,networkSegments);
 }
 const store=createStore(null);store.update({networkSegments:{revision:Number.MAX_SAFE_INTEGER,config:config([])}});
 error(()=>new NetworkSegmentSettings(store).replace(config([]),Number.MAX_SAFE_INTEGER),'segment-revision-budget');
});
test('IPv4 arbitrary overlapping prefixes agree with independent 32-bit string prefix oracle', () => {
 let seed=381975;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
 const ip=n=>[24,16,8,0].map(shift=>(n>>>shift)&255).join('.'),bits=n=>n.toString(2).padStart(32,'0');
 const fixtures=Array.from({length:64},(_,i)=>({id:'s'+i,value:random(),prefix:i%33,priority:i}));
 const model=compile(config(fixtures.map(f=>segment(f.id,[ip(f.value)+'/'+f.prefix],{priority:f.priority}))));
 for(let i=0;i<2048;i++) {const value=random(),matching=fixtures.filter(f=>bits(value).startsWith(bits(f.value).slice(0,f.prefix))).sort((a,b)=>b.prefix-a.prefix||b.priority-a.priority);
  assert.equal(model.classify(ip(value)).segmentId,matching[0]?.id??null);
 }
});
test('IPv6 arbitrary bit prefixes agree with independent 128-character bit prefix oracle', () => {
 let seed=7391;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
 const hex=()=>Array.from({length:4},()=>random().toString(16).padStart(8,'0')).join('');
 const ip=h=>h.match(/.{4}/g).join(':'),bits=h=>[...h].map(c=>parseInt(c,16).toString(2).padStart(4,'0')).join('');
 const fixtures=Array.from({length:64},(_,i)=>({id:'s'+i,hex:hex(),prefix:(i*17)%129,priority:i}));
 const model=compile(config(fixtures.map(f=>segment(f.id,[ip(f.hex)+'/'+f.prefix],{priority:f.priority}))));
 for(let i=0;i<1024;i++) {const value=hex(),matching=fixtures.filter(f=>bits(value).startsWith(bits(f.hex).slice(0,f.prefix))).sort((a,b)=>b.prefix-a.prefix||b.priority-a.priority);
  assert.equal(model.classify(ip(value)).segmentId,matching[0]?.id??null);
 }
});
