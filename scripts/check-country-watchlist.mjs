import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CountryWatchlist, normalizeCountryWatchlist } from '../public/country-watchlist.js';
import { AnalyticsStore } from '../server/analytics-store.js';
import { DNSPoller } from '../server/dns-poller.js';
const frame=(code,extra={})=>({data:{provenance:'observed'},destination:{countryCode:code,geoSource:'Fixture',...extra}});
const row=(id,at,messages=[frame('FR')],mode='live')=>({id,receivedAt:at,query:{timestampMs:at,acquisitionMode:mode,filtered:false},messages});
test('recognized CLDR territories normalize and unknown codes cannot be monitored',()=>{
 assert.deepEqual(normalizeCountryWatchlist(['fr',' FR ','JP']),['FR','JP']);
 for(const list of [['ZZ'],['UK'],['EU'],['<img>'],Array(65).fill('FR')])assert.throws(()=>normalizeCountryWatchlist(list));
});
test('counts distinct query-country hits and rejects inferred, blocked or unsourced guesses',()=>{
 const watch=new CountryWatchlist({now:()=>1000});watch.configure(['FR','JP']);
 const blocked={...row('b',1000),query:{filtered:true}};
 const result=watch.update({queries:[row('a',1000,[frame('FR'),frame('FR'),frame('JP')]),blocked,row('c',1000,[frame('FR',{geoSource:null})])]});
 assert.deepEqual(result.rows,[{code:'FR',hits:1},{code:'JP',hits:1}]);assert.equal(result.unknownQueries,1);
});
test('notices require fresh live observations and never repeat on snapshot, import or reconfiguration',()=>{
 let now=1000;const watch=new CountryWatchlist({now:()=>now});
 const historical=row('history',500);
 watch.configure(['FR'],true,{queries:[historical]});
 now=2000;
 const live=row('live',2000);
 let result=watch.update({queries:[historical,live,row('backfill',2000,[frame('FR')],'backfill'),row('unknown',2000,[frame('FR')],'unknown')]});
 assert.equal(result.notices.length,1);
 assert.equal(watch.update({queries:[live]}).notices.length,1);
 watch.configure(['FR','JP'],true,{queries:[live]});watch.update({queries:[live]});
 assert.equal(watch.notices.length,1);
});
test('notice log and identity set remain bounded and reset drops the session log',()=>{
 let now=0;const watch=new CountryWatchlist({now:()=>now});watch.configure(['FR'],true);now=1000;
 watch.update({queries:Array.from({length:100},(_,i)=>row(String(i),now))});
 assert.equal(watch.notices.length,50);assert.equal(watch.omitted,50);
 watch.clearNotices();assert.equal(watch.notices.length,0);
});
test('acquisition mode follows successful commit/enrichment and clears after completion',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-watch-mode-'));
 const store=new AnalyticsStore(path.join(dir,'analytics.sqlite'));store.trackAcquisitionModes=true;
 t.after(()=>{store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 const at=Date.now();
 for(const mode of ['live','backfill','unknown']){
  store.commitPage('fixture',[{timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain:mode+'.example',type:'A',status:'NOERROR',filtered:false,answer:['1.1.1.1']}],{newScan:true,scan:null,coverageWindow:{mode}});
 }
 const sent=[];
 const poller=new DNSPoller({}, {getSource:()=>({}),lookup:async()=>({countryCode:'FR',geoSource:'Fixture',lat:47,lng:8})},
  {liveFiltersEnabled:true,geoConcurrency:1,inferDnsAnswers:false},null,{instance:'fixture'},store);
 poller.broadcast=m=>sent.push(m);
 while(store.pendingEvents)await poller.drainEnrichment();
 assert.deepEqual(sent.map(message=>message.queryBatch.acquisitionMode),['live','backfill','unknown']);
 assert.equal(store.acquisitionModes.size,0);
});

test('rolled back admissions never seed notices, pruning discards modes and restart is unknown', t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-watch-recovery-'));
 const file=path.join(dir,'analytics.sqlite');let store=new AnalyticsStore(file);store.trackAcquisitionModes=true;
 t.after(()=>{store.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);});
 const at=Date.now()-3*86400000;
 const entry={timestamp:new Date(at),timestampRaw:new Date(at).toISOString(),client:'192.0.2.1',domain:'recovery.example',type:'A',answer:['1.1.1.1']};
 const state={newScan:true,scan:null,coverageWindow:{mode:'live'}};
 store.db.exec("CREATE TRIGGER fail_watch BEFORE INSERT ON dns_events BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;");
 assert.throws(()=>store.commitPage('fixture',[entry],state),/fixture rollback/);
 assert.equal(store.acquisitionModes?.size??0,0);assert.equal(store.pendingEvents,0);
 store.db.exec('DROP TRIGGER fail_watch');store.commitPage('fixture',[entry],state);
 assert.equal(store.acquisitionModes.size,1);
 store.prune({rawDays:1,rollupDays:7,pruningEnabled:true});
 assert.equal(store.pendingEvents,0);assert.equal(store.acquisitionModes.size,0);
 store.commitPage('fixture',[entry],state);assert.equal(store.acquisitionModes.size,1);
 store.close();store=new AnalyticsStore(file);store.trackAcquisitionModes=true;
 assert.equal(store.pendingEvents,1);assert.equal(store.acquisitionModes?.size??0,0);
});
