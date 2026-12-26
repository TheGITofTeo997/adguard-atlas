import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { countryNames, homepageSummary } from './homepage.js';
import { migrateNormalization } from './normalization-migration.js';
import { StorageMaintenance } from './storage-maintenance.js';

// Nanoseconds are retained in the payload and identity. SQLite timestamps are
// milliseconds only for range selection, never for identity or cursor creation.
function identity(event) {
  return createHash('sha256').update(JSON.stringify([
    event.timestampRaw, event.client, event.domain, event.type, event.status,
    event.answer, event.cname, event.identityFiltered ?? event.filtered, event.cached, event.elapsed, event.upstream
  ])).digest('hex');
}

const STARTUP_MARGIN_BYTES = 1024 ** 2;

function fileBytes(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

function extraSpaceNeeded(file, operation) {
  const size = fileBytes(file) + fileBytes(file + '-wal');
  // Estimate working space for fresh schema, migration copy + WAL, or index + WAL.
  // This is headroom, not a hard cap; SQLite and concurrent I/O can use more.
  const multiplier = operation === 'migration' ? 3 : operation === 'retention-index' ? 1 : 0;
  return STARTUP_MARGIN_BYTES + multiplier * size;
}

function startupSpaceError(file, storageHealth, operation) {
  const required = storageHealth.minFreeBytes + extraSpaceNeeded(file, operation);
  let freeBytes;
  try {
    const { bavail, bsize } = fs.statfsSync(path.dirname(file));
    freeBytes = Number(bavail) * Number(bsize);
  } catch { return null; } // Match StorageHealth on filesystems without free-space reporting.
  if (!(freeBytes < required)) return null;
  const error = new Error(`Analytics startup deferred (${operation}): requires ${required} free bytes, found ${freeBytes}. Free disk space and restart Atlas.`);
  error.code = 'ATLAS_STARTUP_STORAGE_PRESSURE';
  return error;
}

function inspectVersion(file) {
  if (fileBytes(file) === 0 && fileBytes(file + '-wal') === 0) return 0;
  const reader = new DatabaseSync(file, { readOnly: true });
  try { return reader.prepare('PRAGMA user_version').get().user_version; }
  finally { reader.close(); }
}

export class AnalyticsStore {
  constructor(file, { maxEvents = 1_000_000, maxPending = 10_000, storageHealth = null } = {}) {
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 ||
        !Number.isSafeInteger(maxPending) || maxPending < 1) throw new Error('Invalid storage budget');
    this.maxEvents = maxEvents;
    this.maxPending = maxPending;
    this.storageHealth = storageHealth;
    const checkSpace = storageHealth && file !== ':memory:'
      ? operation => startupSpaceError(file, storageHealth, operation) : () => null;
    if (storageHealth && file !== ':memory:') {
      // Read the committed schema (including any WAL) without opening a writer.
      const currentVersion = inspectVersion(file);
      if (currentVersion < 3) {
        const error = checkSpace(currentVersion === 0 ? 'bootstrap' : 'migration');
        if (error) throw error;
      }
    }
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > 3) {
      this.db.close();
      throw new Error('Analytics schema is newer than this Atlas version');
    }
    // Pointer maps must be enabled before creating tables. Existing databases
    // keep their format and can be compacted offline without a startup VACUUM.
    if (version === 0) this.db.exec('PRAGMA auto_vacuum=INCREMENTAL');
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    this.db.exec('PRAGMA journal_size_limit=1048576; PRAGMA wal_autocheckpoint=256');
    this.migrationBackup = null;
    if (version > 0 && version < 3 && file !== ':memory:') {
      try {
        this.migrationBackup = `${file}.before-v3-${randomUUID()}.sqlite`;
        this.db.prepare('VACUUM INTO ?').run(this.migrationBackup);
        const backup = new DatabaseSync(this.migrationBackup, { readOnly: true });
        try {
          if (backup.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
              backup.prepare('PRAGMA user_version').get().user_version !== version) {
            throw new Error('Analytics migration backup failed validation');
          }
        } finally { backup.close(); }
      } catch (error) { this.db.close(); throw error; }
    }
    if (version < 1) this.db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS checkpoints (
        instance TEXT PRIMARY KEY, state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scan_counts (
        instance TEXT NOT NULL, fingerprint TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(instance, fingerprint)
      );
      CREATE TABLE IF NOT EXISTS dns_events (
        id INTEGER PRIMARY KEY, instance TEXT NOT NULL, fingerprint TEXT NOT NULL,
        occurrence INTEGER NOT NULL, timestamp_ms INTEGER NOT NULL,
        payload TEXT NOT NULL, enriched INTEGER NOT NULL DEFAULT 0,
        UNIQUE(instance, fingerprint, occurrence)
      );
      CREATE INDEX IF NOT EXISTS events_time ON dns_events(instance,timestamp_ms,id);
      CREATE INDEX IF NOT EXISTS events_pending ON dns_events(enriched,id);
      PRAGMA user_version=1;
      COMMIT;`);
    if (version < 2) {
      try {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE dns_answers (
            event_id INTEGER NOT NULL REFERENCES dns_events(id) ON DELETE CASCADE,
            ip TEXT NOT NULL, provenance TEXT NOT NULL, destination TEXT,
            PRIMARY KEY(event_id,ip,provenance)
          );
          CREATE TABLE query_rollups (
            minute INTEGER NOT NULL, instance TEXT NOT NULL, queries INTEGER NOT NULL,
            blocked INTEGER NOT NULL, nxdomain INTEGER NOT NULL, cached INTEGER NOT NULL,
            PRIMARY KEY(minute,instance)
          );
          INSERT INTO query_rollups
            SELECT CAST(timestamp_ms/60000 AS INTEGER), instance, count(*),
              sum(coalesce(json_extract(payload,'$.filtered'),0)),
              sum(coalesce(json_extract(payload,'$.status')='NXDOMAIN',0)),
              sum(coalesce(json_extract(payload,'$.cached'),0))
            FROM dns_events GROUP BY 1,2;
          CREATE TABLE country_rollups (
            minute INTEGER NOT NULL, instance TEXT NOT NULL, country TEXT NOT NULL,
            hits INTEGER NOT NULL, PRIMARY KEY(minute,instance,country)
          );
          PRAGMA user_version=2;
          COMMIT;`);
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        this.db.close();
        throw error;
      }
    }
    if (version < 3) {
      try { migrateNormalization(this.db); }
      catch (error) { this.db.close(); throw error; }
    }
    this.normalization = JSON.parse(this.db.prepare("SELECT value FROM analytics_metadata WHERE key='normalization_v3'").get().value);
    this.readState = this.db.prepare('SELECT state FROM checkpoints WHERE instance=?');
    this.writeState = this.db.prepare('INSERT INTO checkpoints VALUES (?,?) ON CONFLICT(instance) DO UPDATE SET state=excluded.state');
    this.readCount = this.db.prepare('SELECT count FROM scan_counts WHERE instance=? AND fingerprint=?');
    this.writeCount = this.db.prepare('INSERT INTO scan_counts VALUES (?,?,?) ON CONFLICT(instance,fingerprint) DO UPDATE SET count=excluded.count');
    this.clearCounts = this.db.prepare('DELETE FROM scan_counts WHERE instance=?');
    this.insertEvent = this.db.prepare('INSERT OR IGNORE INTO dns_events(instance,fingerprint,occurrence,timestamp_ms,payload) VALUES (?,?,?,?,?)');
    this.eventCount = this.db.prepare('SELECT count(*) n FROM dns_events').get().n;
    this.pendingEvents = this.db.prepare('SELECT count(*) n FROM dns_events WHERE enriched=0').get().n;
    this.retentionIndexReady = Boolean(this.db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='index' AND name='events_retention'"
    ).get());
    if (!this.retentionIndexReady && !checkSpace('retention-index')) {
      this.db.exec('CREATE INDEX IF NOT EXISTS events_retention ON dns_events(timestamp_ms,id)');
      this.retentionIndexReady = true;
    }
    this.storageHealth?.invalidate?.();
    if (storageHealth) {
      const pageSize = this.db.prepare('PRAGMA page_size').get().page_size;
      this.db.exec(`PRAGMA max_page_count=${Math.floor(storageHealth.quotaBytes / pageSize)}`);
    }
    this.addQuery = this.db.prepare(`INSERT INTO query_rollups VALUES (?,?,1,?,?,?)
      ON CONFLICT(minute,instance) DO UPDATE SET queries=queries+1,
        blocked=blocked+excluded.blocked, nxdomain=nxdomain+excluded.nxdomain, cached=cached+excluded.cached`);
    this.addCountry = this.db.prepare(`INSERT INTO country_rollups VALUES (?,?,?,1)
      ON CONFLICT(minute,instance,country) DO UPDATE SET hits=hits+1`);
    this.readPending = this.db.prepare('SELECT * FROM dns_events WHERE id=? AND enriched=0');
    this.insertAnswer = this.db.prepare('INSERT OR IGNORE INTO dns_answers VALUES (?,?,?,?)');
    this.markEnriched = this.db.prepare('UPDATE dns_events SET enriched=1 WHERE id=?');
    this.maintenance = new StorageMaintenance(this);
  }

  state(instance) {
    const row = this.readState.get(instance);
    return row ? JSON.parse(row.state) : null;
  }

  // An accepted page, multiplicities, and resume cursor share one transaction.
  // Any write error rolls the entire page back, including the checkpoint.
  commitPage(instance, entries, state) {
    return this.commitPages(instance, [{ entries, state }]);
  }

  commitPages(instance, pages) {
    this.storageHealth?.assertWritable();
    let inserted = 0;
    const streamModes=this.trackAcquisitionModes?[]:null;
    const networkIds=this.networkHistory?.instance===instance?[]:null;let networkLoss=null;
    const segmentIds=this.segmentHistory?.instance===instance?[]:null;let segmentLoss=null;
    const clientIds=this.clientHistory?.instance===instance?[]:null;let clientLoss=null;
    const securityIds=this.securityCore?.instance===instance?[]:null;let securityLoss=null;
    const scopedFirstSeenIds=this.securityFirstSeen?.instance===instance?[]:null;let scopedFirstSeenLoss=null,scopedFirstSeenCount=0;
    const firstSeenIds = this.firstSeen?.instance===instance ? [] : null;
    const liveIds = this.continents && this.continents.instance === instance ? [] : null;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      for (const { entries, state } of pages) {
        if (state.newScan) this.clearCounts.run(instance);
        for (const entry of entries) {
          const fingerprint = identity(entry);
          const occurrence = (this.readCount.get(instance, fingerprint)?.count ?? 0) + 1;
          this.writeCount.run(instance, fingerprint, occurrence);
          const insertion = this.insertEvent.run(
            instance, fingerprint, occurrence, Number(entry.timestamp), JSON.stringify(entry)
          );
          const changes = Number(insertion.changes);
          if(changes&&streamModes)streamModes.push([insertion.lastInsertRowid,state.coverageWindow?.mode??'unknown']);
          if(changes&&networkIds&&state.coverageWindow?.mode==='live'){
           const timestamp=Number(entry.timestamp);
           if(networkIds.length<this.networkHistory.maxPending)networkIds.push({id:insertion.lastInsertRowid,mode:'live',timestamp});
           else networkLoss={from:Math.min(networkLoss?.from??timestamp,timestamp),to:Math.max(networkLoss?.to??timestamp,timestamp),count:(networkLoss?.count??0)+1};
          }
          if(changes&&firstSeenIds)firstSeenIds.push({id:insertion.lastInsertRowid,mode:state.coverageWindow?.mode??'unknown'});
          if(changes&&segmentIds&&state.coverageWindow?.mode==='live'){
           const timestamp=Number(entry.timestamp);
           if(segmentIds.length<this.segmentHistory.maxPending)segmentIds.push({id:insertion.lastInsertRowid,mode:'live',timestamp});
           else segmentLoss={from:Math.min(segmentLoss?.from??timestamp,timestamp),to:Math.max(segmentLoss?.to??timestamp,timestamp),count:(segmentLoss?.count??0)+1};
          }
          if(changes&&clientIds&&state.coverageWindow?.mode==='live'){
           const timestamp=Number(entry.timestamp);
           if(clientIds.length<this.clientHistory.maxPending)clientIds.push({id:insertion.lastInsertRowid,mode:'live',timestamp});
           else clientLoss={from:Math.min(clientLoss?.from??timestamp,timestamp),to:Math.max(clientLoss?.to??timestamp,timestamp),count:(clientLoss?.count??0)+1};
          }
          if (changes && liveIds && state.coverageWindow?.mode === 'live') liveIds.push(insertion.lastInsertRowid);
          if(changes&&securityIds&&state.coverageWindow?.mode==='live'){
           const timestamp=Number(entry.timestamp);
           if(securityIds.length<this.securityCore.maxPending)securityIds.push({id:insertion.lastInsertRowid,mode:'live',timestamp});
           else securityLoss={from:Math.min(securityLoss?.from??timestamp,timestamp),to:Math.max(securityLoss?.to??timestamp,timestamp),count:(securityLoss?.count??0)+1};
          }
          if(changes&&scopedFirstSeenIds&&state.coverageWindow?.mode==='live'){scopedFirstSeenCount++;
           const timestamp=Number(entry.timestamp);
           if(scopedFirstSeenIds.length<this.securityFirstSeen.maxPending)scopedFirstSeenIds.push({id:insertion.lastInsertRowid,mode:'live',timestamp,fingerprint,occurrence});
           else scopedFirstSeenLoss={from:Math.min(scopedFirstSeenLoss?.from??timestamp,timestamp),to:Math.max(scopedFirstSeenLoss?.to??timestamp,timestamp),count:(scopedFirstSeenLoss?.count??0)+1};
          }
          inserted += changes;
          if (changes) this.addQuery.run(Math.floor(Number(entry.timestamp) / 60000), instance,
            Number(Boolean(entry.filtered)), Number(entry.status === 'NXDOMAIN'), Number(Boolean(entry.cached)));
        }
        const { newScan, ...saved } = state;
        if (!saved.scan) this.clearCounts.run(instance);
        this.writeState.run(instance, JSON.stringify(saved));
      }
      if (this.eventCount + inserted > this.maxEvents || this.pendingEvents + inserted > this.maxPending) {
        throw new Error('Analytics storage budget reached; collection deferred');
      }
      this.db.exec('COMMIT');
      this.eventCount += inserted;
      this.pendingEvents += inserted;
      this.storageHealth?.writeSucceeded?.();
      if (liveIds?.length) this.projectContinents('admit', liveIds);
      if(firstSeenIds?.length)this.projectFirstSeen('admit',firstSeenIds);
      if(networkIds?.length)this.projectNetwork('admit',networkIds);
      if(networkLoss)this.projectNetwork('dropAdmissions',networkLoss);
      if(segmentIds?.length)this.projectSegments('admit',segmentIds);
      if(segmentLoss)this.projectSegments('dropAdmissions',segmentLoss);
      if(clientIds?.length)this.projectClients('admit',clientIds);
      if(clientLoss)this.projectClients('dropAdmissions',clientLoss);
      if(securityIds?.length)this.projectSecurity('admit',securityIds);
      if(securityLoss)this.projectSecurity('dropAdmissions',securityLoss);
      if(scopedFirstSeenIds?.length)this.projectSecurityFirstSeen('admit',scopedFirstSeenIds);
      if(scopedFirstSeenLoss)this.projectSecurityFirstSeen('dropAdmissions',{...scopedFirstSeenLoss,phase:'admission'});
      if(scopedFirstSeenIds)this.projectSecurityFirstSeen('observeCoverage',{admissions:scopedFirstSeenCount,metadata:pages.map(({state})=>({coverage:state.coverage,coverageWindow:state.coverageWindow??null,lastSuccess:state.lastSuccess,gaps:state.gaps??[]}))});
      if(this.securityCore?.instance===instance)this.projectSecurity('observeCoverage',pages.map(({state})=>({coverage:state.coverage,coverageWindow:state.coverageWindow??null,lastSuccess:state.lastSuccess,gaps:state.gaps??[]})));
      if(streamModes?.length){this.acquisitionModes??=new Map();for(const [id,mode] of streamModes)if(this.acquisitionModes.size<this.maxPending)this.acquisitionModes.set(id,mode);}
      return inserted;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      this.storageHealth?.recordFailure?.(error);
      throw error;
    }
  }

  // A projection error after COMMIT must never signal a retry to M0.
  projectContinents(method, batch) {
    try { this.continents[method](batch); }
    catch {
      console.error('Continent projection unavailable');
      this.continents.failed = true;
    }
  }

  projectFirstSeen(method,batch){
    try{this.firstSeen[method](batch);}
    catch{console.error('First-seen projection unavailable');this.firstSeen.failed=true;}
  }

  projectNetwork(method,batch){
    try{this.networkHistory[method](batch);}
    catch{console.error('Network projection unavailable');this.networkHistory.failed=true;}
  }

  projectSegments(method,batch){
    try{this.segmentHistory[method](batch);}
    catch{console.error('Segment history unavailable');try{this.segmentHistory.unavailable(Array.isArray(batch)?batch:[{timestamp:batch?.from},{timestamp:batch?.to}]);}catch{this.segmentHistory.failed=true;}}
  }
  projectClients(method,batch){
    try{this.clientHistory[method](batch);}
    catch{console.error('Client history unavailable');try{this.clientHistory.unavailable(Array.isArray(batch)?batch:[{timestamp:batch?.from},{timestamp:batch?.to}]);}catch{this.clientHistory.failed=true;}}
  }
  projectSecurity(method,batch){
    try{this.securityCore[method](batch);}
    catch{console.error('Security capture unavailable');try{this.securityCore.unavailable(Array.isArray(batch)?batch:[{timestamp:batch?.from},{timestamp:batch?.to}]);}catch{this.securityCore.failed=true;}}
  }
  projectSecurityFirstSeen(method,batch){
    try{this.securityFirstSeen[method](batch);}
    catch{console.error('Scoped First Seen capture unavailable');try{this.securityFirstSeen.unavailable(Array.isArray(batch)?batch:[{timestamp:batch?.from},{timestamp:batch?.to}]);}catch{this.securityFirstSeen.failed=true;}}
  }

  pending(limit = 50) {
    return this.db.prepare('SELECT id,payload FROM dns_events WHERE enriched=0 ORDER BY id LIMIT ?')
      .all(limit).map(row => {
        const entry = JSON.parse(row.payload);
        entry.timestamp = new Date(entry.timestamp);
        return { id: row.id, entry };
      });
  }

  complete(id, lookups = [], inferred = false) {
    return this.completeBatch([{ id, lookups, inferred }]).includes(id);
  }

  completeBatch(enrichments) {
    this.storageHealth?.assertWritable();
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const completed = [];
      const projection = this.continents ? [] : null;
      const firstSeenProjection = this.firstSeen ? [] : null;
      const networkProjection=this.networkHistory?[]:null;
      const segmentProjection=this.segmentHistory?[]:null;let segmentLoss=null;
      const clientProjection=this.clientHistory?[]:null;let clientLoss=null;
      const securityProjection=this.securityCore?[]:null;let securityLoss=null;
      const scopedFirstSeenProjection=this.securityFirstSeen?[]:null;let scopedFirstSeenLoss=null;
      for (const { id, lookups = [], inferred = false, segmentAssignment } of enrichments) {
        const event = this.readPending.get(id);
        if (!event) continue;
        const payload = JSON.parse(event.payload);
        const observed = new Set(payload.answer);
        const answers = lookups.filter(({ ip }) => inferred || observed.has(ip));
        for (const { ip, destination } of answers) {
          this.insertAnswer.run(id, ip, inferred ? 'inferred' : 'observed', JSON.stringify(destination ?? null));
        }
        if (!payload.filtered && !inferred) {
          for (const country of countryNames(answers)) {
            this.addCountry.run(Math.floor(event.timestamp_ms / 60000), event.instance, country);
          }
        }
        if (projection && this.continents.pending.has(id)) {
          projection.push({ id, timestamp: event.timestamp_ms, excluded: payload.filtered || inferred, observed, answers });
        }
        if(firstSeenProjection&&this.firstSeen.pending.has(id))firstSeenProjection.push({id,timestamp:event.timestamp_ms,excluded:payload.filtered||inferred,observed,answers});
        if(networkProjection&&this.networkHistory.pending.has(id))networkProjection.push({id,timestamp:event.timestamp_ms,observed,answers,inferred,
          query:{client:payload.client,domain:payload.domain,recordType:payload.type,status:payload.status,filtered:Boolean(payload.filtered)}});
        if(segmentProjection&&this.segmentHistory.pending.has(id)){
         if(segmentProjection.length<256)segmentProjection.push({id,timestamp:event.timestamp_ms,observed,answers,inferred,segmentAssignment,filteringKnown:typeof payload.filtered==='boolean',
          query:{client:payload.client,domain:payload.domain,recordType:payload.type,status:payload.status,filtered:Boolean(payload.filtered)}});
         else segmentLoss={from:Math.min(segmentLoss?.from??event.timestamp_ms,event.timestamp_ms),to:Math.max(segmentLoss?.to??event.timestamp_ms,event.timestamp_ms),count:(segmentLoss?.count??0)+1};
        }
        if(clientProjection&&this.clientHistory.pending.has(id)){
         if(clientProjection.length<256)clientProjection.push({id,timestamp:event.timestamp_ms,observed,answers,inferred,segmentAssignment,filteringKnown:typeof payload.filtered==='boolean',
          query:{client:payload.client,domain:payload.domain,recordType:payload.type,status:payload.status,filtered:Boolean(payload.filtered)}});
         else clientLoss={from:Math.min(clientLoss?.from??event.timestamp_ms,event.timestamp_ms),to:Math.max(clientLoss?.to??event.timestamp_ms,event.timestamp_ms),count:(clientLoss?.count??0)+1};
        }
        this.markEnriched.run(id);
        if(securityProjection&&this.securityCore.pending.has(id)){
         if(securityProjection.length<256)securityProjection.push({id,timestamp:event.timestamp_ms,segmentAssignment,filteringKnown:payload.filteringKnown===true&&typeof payload.filtered==='boolean',
          query:{client:payload.client,domain:payload.domain,recordType:payload.type,status:payload.status,filtered:payload.filtered}});
         else securityLoss={from:Math.min(securityLoss?.from??event.timestamp_ms,event.timestamp_ms),to:Math.max(securityLoss?.to??event.timestamp_ms,event.timestamp_ms),count:(securityLoss?.count??0)+1};
        }
        if(scopedFirstSeenProjection&&this.securityFirstSeen.pending.has(id)){
         if(scopedFirstSeenProjection.length<256)scopedFirstSeenProjection.push({id,timestamp:event.timestamp_ms,fingerprint:event.fingerprint,occurrence:event.occurrence,observed,answers,inferred,segmentAssignment,filteringKnown:payload.filteringKnown===true&&typeof payload.filtered==='boolean',query:{client:payload.client,domain:payload.domain,filtered:payload.filtered}});
         else scopedFirstSeenLoss={from:Math.min(scopedFirstSeenLoss?.from??event.timestamp_ms,event.timestamp_ms),to:Math.max(scopedFirstSeenLoss?.to??event.timestamp_ms,event.timestamp_ms),count:(scopedFirstSeenLoss?.count??0)+1};
        }
        completed.push(id);
      }
      this.db.exec('COMMIT');
      this.pendingEvents -= completed.length;
      if(this.acquisitionModes)for(const id of completed)this.acquisitionModes.delete(id);
      this.storageHealth?.writeSucceeded?.();
      if (projection?.length) this.projectContinents('record', projection);
      if(firstSeenProjection?.length)this.projectFirstSeen('record',firstSeenProjection);
      if(networkProjection?.length)this.projectNetwork('record',networkProjection);
      if(segmentLoss)this.projectSegments('dropAdmissions',segmentLoss);
      if(segmentProjection?.length)this.projectSegments('record',segmentProjection);
      if(clientLoss)this.projectClients('dropAdmissions',clientLoss);
      if(clientProjection?.length)this.projectClients('record',clientProjection);
      if(securityLoss)this.projectSecurity('dropAdmissions',securityLoss);
      if(securityProjection?.length)this.projectSecurity('record',securityProjection);
      if(scopedFirstSeenLoss)this.projectSecurityFirstSeen('dropAdmissions',scopedFirstSeenLoss);
      if(scopedFirstSeenProjection?.length)this.projectSecurityFirstSeen('record',scopedFirstSeenProjection);
      return completed;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      this.storageHealth?.recordFailure?.(error);
      throw error;
    }
  }

  snapshot(now = Date.now()) {
    const minute = Math.floor(now / 60000);
    return homepageSummary(this.db.prepare(`SELECT country,sum(hits) hits FROM country_rollups
      WHERE minute>? AND minute<=? GROUP BY country`).all(minute - 15, minute));
  }

  counts() {
    return this.db.prepare('SELECT count(*) events,coalesce(sum(enriched=0),0) pending FROM dns_events').get();
  }

  prune({ rawDays, rollupDays, pruningEnabled }, now = Date.now(), limit = 500) {
    if (!pruningEnabled) return { raw: 0, rollups: 0, enabled: false };
    if (!this.retentionIndexReady) return { raw: 0, rollups: 0, enabled: true, deferred: 'retention-index' };
    if (!Number.isInteger(rawDays) || rawDays < 1 || !Number.isInteger(rollupDays) ||
        rollupDays < rawDays || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error('Invalid retention budget');
    }
    const rawCutoff = now - rawDays * 86400000;
    const rollupCutoff = Math.floor((now - rollupDays * 86400000) / 60000);
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const removedPending = this.db.prepare(`SELECT count(*) n FROM dns_events WHERE enriched=0 AND id IN
        (SELECT id FROM dns_events WHERE timestamp_ms<? ORDER BY timestamp_ms,id LIMIT ?)`)
        .get(rawCutoff, limit).n;
      const raw = Number(this.db.prepare(`DELETE FROM dns_events WHERE id IN
        (SELECT id FROM dns_events WHERE timestamp_ms<? ORDER BY timestamp_ms,id LIMIT ?)`)
        .run(rawCutoff, limit).changes);
      let rollups = 0;
      for (const table of ['query_rollups', 'country_rollups']) {
        rollups += Number(this.db.prepare(`DELETE FROM ${table} WHERE rowid IN
          (SELECT rowid FROM ${table} WHERE minute<? ORDER BY minute LIMIT ?)`)
          .run(rollupCutoff, limit).changes);
      }
      this.db.exec('COMMIT');
      this.eventCount -= raw;
      this.pendingEvents -= removedPending;
      if (removedPending && this.continents) this.projectContinents('discardPending');
      if(removedPending&&this.firstSeen)this.projectFirstSeen('discardPending');
      if(removedPending&&this.networkHistory)this.projectNetwork('discardPending');
      if(removedPending&&this.segmentHistory)this.projectSegments('discardPending');
      if(removedPending&&this.clientHistory)this.projectClients('discardPending');
      if(removedPending&&this.securityCore)this.projectSecurity('discardPending');
      if(removedPending&&this.securityFirstSeen)this.projectSecurityFirstSeen('discardPending');
      if(removedPending)this.acquisitionModes?.clear();
      this.lastPrune = { at: now, raw, rollups };
      this.storageHealth?.invalidate?.();
      return { raw, rollups, enabled: true };
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      this.storageHealth?.recordFailure?.(error);
      throw error;
    }
  }

  close() {
    if (this.continents) this.projectContinents('close');
    if(this.firstSeen)this.projectFirstSeen('close');
    this.db.close();
  }
}
