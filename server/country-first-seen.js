import { DatabaseSync } from 'node:sqlite';
import { regionForTerritory } from './territory-regions.js';
import { isPublicAddress } from './ip-address.js';

// Bounded per-instance registry. No raw scans and no notification side effects.
export class CountryFirstSeen {
  constructor(file,{instance,maxPending,storageHealth,now=Date.now}){
    if(typeof instance!=='string'||!instance||!Number.isSafeInteger(maxPending)||maxPending<1)throw Error('Invalid first-seen settings');
    Object.assign(this,{instance,maxPending,storageHealth,now});
    this.started=now();this.pending=new Map();this.rows=new Map();this.dirty=new Set();this.skipped=0;this.failed=false;
    this.checkStorage();
    this.db=new DatabaseSync(file);
    try{
      const pages=Math.floor(1024**2/this.db.prepare('PRAGMA page_size').get().page_size);
      this.db.exec('PRAGMA busy_timeout=0;PRAGMA max_page_count='+pages+';CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS first_seen(code TEXT PRIMARY KEY,firstMs INTEGER NOT NULL,lastMs INTEGER NOT NULL,newLiveAt INTEGER)');
      const get=this.db.prepare('SELECT value FROM metadata WHERE key=?');
      const saved=get.get('instance');
      if(saved&&saved.value!==instance)throw Error('First-seen instance mismatch');
      this.db.prepare('INSERT OR IGNORE INTO metadata VALUES (?,?)').run('instance',instance);
      this.db.prepare('INSERT OR IGNORE INTO metadata VALUES (?,?)').run('observingSince',String(this.started));
      this.observingSince=Number(get.get('observingSince').value);
      if(!Number.isSafeInteger(this.observingSince)||this.observingSince<0)throw Error('Invalid first-seen coverage');
      const rows=this.db.prepare('SELECT * FROM first_seen LIMIT 258').all();
      if(rows.length>257)throw Error('First-seen row budget');
      for(const row of rows){
        if(!regionForTerritory(row.code)||!Number.isSafeInteger(row.firstMs)||!Number.isSafeInteger(row.lastMs)||row.firstMs<0||row.lastMs<row.firstMs||(row.newLiveAt!==null&&(!Number.isSafeInteger(row.newLiveAt)||row.newLiveAt<row.firstMs||row.newLiveAt>row.lastMs)))throw Error('Invalid first-seen data');
        this.rows.set(row.code,{...row});
      }
      this.write=this.db.prepare('INSERT OR REPLACE INTO first_seen VALUES (?,?,?,?)');
    }catch(error){this.db.close();throw error;}
  }
  checkStorage(){if(this.storageHealth&&this.storageHealth.sample().state!=='healthy')throw Error('Storage pressure');}
  admit(entries){
    for(const entry of entries){
      if(this.pending.size>=this.maxPending){this.skipped++;continue;}
      this.pending.set(entry.id,['live','backfill'].includes(entry.mode)?entry.mode:'unknown');
    }
  }
  record(events){
    for(const event of events){
      const mode=this.pending.get(event.id);if(mode===undefined)continue;this.pending.delete(event.id);
      if(event.excluded)continue;
      if(!Number.isSafeInteger(event.timestamp)||event.timestamp<0||event.timestamp>this.now()+2000){this.skipped++;continue;}
      const codes=new Set();
      for(const {ip,destination:d} of event.answers.slice(0,64)){
        if(event.observed.has(ip)&&isPublicAddress(ip)&&typeof d?.geoSource==='string'&&d.geoSource.trim()&&regionForTerritory(d.countryCode))codes.add(d.countryCode.toUpperCase());
      }
      if(event.answers.length>64)this.skipped++;
      for(const code of codes){
        const previous=this.rows.get(code);
        const live=mode==='live'&&event.timestamp>=this.started;
        const row=previous?{...previous,firstMs:Math.min(previous.firstMs,event.timestamp),lastMs:Math.max(previous.lastMs,event.timestamp)}:
          {code,firstMs:event.timestamp,lastMs:event.timestamp,newLiveAt:live?event.timestamp:null};
        if(previous?.newLiveAt!=null&&event.timestamp<previous.newLiveAt)row.newLiveAt=null;
        if(!previous||row.firstMs!==previous.firstMs||row.lastMs!==previous.lastMs||row.newLiveAt!==previous.newLiveAt){
          this.rows.set(code,row);this.dirty.add(code);
        }
      }
    }
  }
  discardPending(){this.skipped+=this.pending.size;this.pending.clear();}
  flushClosed(){
    const minute=Math.floor(this.now()/60000);if(this.lastMinute===minute)return;
    this.lastMinute=minute;this.flush();
  }
  flush(){
    if(!this.dirty.size)return;
    try{
      this.checkStorage();this.db.exec('BEGIN IMMEDIATE');
      for(const code of this.dirty){const r=this.rows.get(code);this.write.run(r.code,r.firstMs,r.lastMs,r.newLiveAt);}
      this.db.exec('COMMIT');this.dirty.clear();
    }catch{
      if(this.db.isTransaction)this.db.exec('ROLLBACK');
      this.failed=true;
    }
  }
  snapshot(){
    return {instance:this.instance,observingSince:this.observingSince,coverage:'partial',upstreamComplete:false,
      durable:this.dirty.size===0,skippedSinceStart:this.skipped,storageErrorSinceStart:this.failed,
      rows:[...this.rows.values()].sort((a,b)=>a.firstMs-b.firstMs||a.code.localeCompare(b.code)).map(row=>({...row}))};
  }
  close(){try{this.flush();}finally{this.db.close();}}
}
