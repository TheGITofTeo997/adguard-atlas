import test from 'node:test';import assert from 'node:assert/strict';
import { createStore } from '../server/store.js';import { NetworkSegmentSettings } from '../server/network-segment-settings.js';
import { DNSPoller } from '../server/dns-poller.js';import { captureSegmentAssignment } from '../server/network-segment-live.js';
import { normalizeSegmentAssignment } from '../public/network-segment-live.js';import { LiveGeographyQueries } from '../public/live-geography-queries.js';
import { serializeLiveGeography } from '../public/live-geography-export.js';
const settings=()=>{const s=new NetworkSegmentSettings(createStore(null));s.create({id:'lan',name:'LAN',cidrs:['192.0.2.0/24'],color:'#123456'},0);return s;};
const entry=()=>({timestamp:new Date(),client:'192.0.2.1',domain:'fixture.example',type:'A',answer:['1.1.1.1','8.8.8.8'],status:'NOERROR',filtered:false});
function poller(s,live=true,lookup=async()=>({lat:47,lng:8,countryCode:'FR',geoSource:'Fixture'})){
 const p=new DNSPoller({}, {getSource:()=>({lat:0,lng:0}),lookup}, {liveFiltersEnabled:live,segmentSettings:s,geoConcurrency:1});p.broadcast=message=>p.frames.push(message);p.frames=[];return p;
}
test('only opt-in complete-query live mode classifies; disabled paths make no settings calls',async()=>{
 const bad={snapshot(){throw Error('unexpected');}};const p=poller(bad,false);await p.processDNSEntry(entry());assert.equal(p.frames.length,2);assert(p.frames.every(m=>!Object.hasOwn(m,'segmentAssignment')));
 const q=poller(null,true);await q.processDNSEntry(entry());assert(q.frames.every(m=>!Object.hasOwn(m,'segmentAssignment')));
});
test('one immutable assignment captured before async enrichment survives config change and spans all answers',async()=>{
 const s=settings();let release,started;const begin=new Promise(r=>started=r),barrier=new Promise(r=>release=r);let lookups=0,classified=0;const original=s.classify.bind(s);s.classify=ip=>{classified++;return original(ip);};
 const p=poller(s,true,async()=>{lookups++;started();await barrier;return {lat:47,lng:8,countryCode:'FR',geoSource:'Fixture'};});
 const task=p.processDNSEntry(entry());await begin;s.update('lan',{name:'Renamed',color:'#abcdef'},1);release();await task;
 assert.equal(classified,1);assert.equal(lookups,2);assert.equal(p.frames.length,2);assert.deepEqual(p.frames[0].segmentAssignment,p.frames[1].segmentAssignment);
 assert.equal(p.frames[0].segmentAssignment.revision,1);assert.equal(p.frames[0].segmentAssignment.name,'LAN');assert.equal(p.frames[0].segmentAssignment.color,'#123456');
 await p.processDNSEntry(entry());assert.equal(p.frames[2].segmentAssignment.revision,2);assert.equal(p.frames[2].segmentAssignment.name,'Renamed');
});
test('mapped sources share segment, invalid and missing sources explicitly Unassigned without DNS guesses',()=>{
 const s=settings();for(const ip of ['192.0.2.42','::ffff:192.0.2.42','::ffff:c000:22a'])assert.equal(captureSegmentAssignment(s,ip).segmentId,'lan');
 for(const ip of ['hostname.local','unknown',null,'10.0.0.1']){const a=captureSegmentAssignment(s,ip);assert.equal(a.status,'unassigned');assert.equal(a.segmentId,null);assert.equal(a.name,'Unassigned');}
});
test('no-answer, blocked and refused commit do not invent destinations or broadcast uncommitted metadata',async()=>{
 const p=poller(settings());const e={...entry(),answer:[],filtered:true};await p.processDNSEntry(e);assert.equal(p.frames.length,1);assert.equal(p.frames[0].destination,null);assert.equal(p.frames[0].segmentAssignment.segmentId,'lan');
 p.frames=[];await p.processDNSEntry(entry(),()=>false);assert.equal(p.frames.length,0);
});
test('complete groups dedup queries, match segment conjunctively, retain revision and export provenance',async()=>{
 const p=poller(settings());await p.processDNSEntry(entry());const live=new LiveGeographyQueries();for(const m of p.frames)live.accept(m);
 const snapshot=live.snapshot({segment:'lan',country:'FR'});assert.equal(snapshot.queries.length,1);assert.equal(snapshot.queries[0].messages.length,2);
 assert.equal(live.snapshot({segment:'other'}).queries.length,0);assert.equal(live.snapshot({segment:'unassigned'}).queries.length,0);
 const data=JSON.parse(serializeLiveGeography({snapshot,filters:{segment:'lan'},capturedAt:Date.now()}));assert.equal(data.records[0].segmentAssignment.revision,1);assert.equal(data.records[0].segmentAssignment.scope,'prepared-observed-source');assert(!Object.hasOwn(data.records[0].segmentAssignment,'cidrs'));
});
test('missing metadata is unknown rather than Unassigned; valid unassigned is selectable',async()=>{
 const p=poller(null);await p.processDNSEntry(entry());const live=new LiveGeographyQueries();for(const m of p.frames)live.accept(m);assert.equal(live.snapshot({segment:'unassigned'}).unknown,1);
 const q=poller(settings());await q.processDNSEntry({...entry(),client:'hostname'});for(const m of q.frames)live.accept(m);const snap=live.snapshot({segment:'unassigned'});assert.equal(snap.unknown,1);assert.equal(snap.queries.length,1);assert.equal(snap.queries[0].query.segmentAssignment.reason,'invalid-address');
});
test('mixed revisions or missing metadata within a query reject the complete group',async()=>{
 const p=poller(settings());await p.processDNSEntry(entry());for(const change of [m=>{m.segmentAssignment.revision++;},m=>{delete m.segmentAssignment;}]){
  const frames=p.frames.map(m=>structuredClone(m));change(frames[1]);const live=new LiveGeographyQueries();assert.equal(live.accept(frames[0]).state,'pending');assert.equal(live.accept(frames[1]).state,'inconsistent');assert.equal(live.snapshot().queries.length,0);assert.equal(live.snapshot().incomplete,1);
 }
});
test('malformed assignments refuse frames; strict payload preserves byte budget and color/text safety',async()=>{
 const valid=captureSegmentAssignment(settings(),'192.0.2.1');for(const patch of [{color:'red'},{revision:-1},{scope:'inferred-device'},{segmentId:'unassigned'},{name:'x'.repeat(65)},{status:'shared-device'},{cidrs:['0.0.0.0/0']}])assert.throws(()=>normalizeSegmentAssignment({...valid,...patch}));
 const p=poller(settings());await p.processDNSEntry(entry());const live=new LiveGeographyQueries({maxBytes:1});assert.equal(live.accept(p.frames[0]).state,'budget-exceeded');assert.equal(live.snapshot().queries.length,0);
 const frame=structuredClone(p.frames[0]);frame.segmentAssignment.color='url(secret)';assert.equal(new LiveGeographyQueries().accept(frame).state,'unavailable');
});
