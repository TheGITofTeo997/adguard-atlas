import { DatabaseSync } from 'node:sqlite';
import { regionForTerritory } from './territory-regions.js';

const MINUTE = 60_000;
const WEEK = 7 * 1440;
const WINDOWS = { '24h': 1440, '7d': WEEK };
const MAX_BYTES = 4 * 1024 ** 2;
const MAX_ANSWERS = 64;
const empty = () => ({ queries: 0, unknown: 0, regions: {}, territories: {} });
const add = (counts, key, n = 1) => { counts[key] = (counts[key] ?? 0) + n; };
const rank = (a, b) => b.hits - a.hits || a.code.localeCompare(b.code);

function observe(bucket, { observed, answers }) {
  const regions = new Set(), territories = new Set(), resolved = new Set();
  for (const { ip, destination } of answers.slice(0, MAX_ANSWERS)) {
    const code = destination?.countryCode;
    const region = regionForTerritory(code);
    if (!region || typeof destination.geoSource !== 'string' || !destination.geoSource.trim()) continue;
    resolved.add(ip);
    regions.add(region);
    territories.add(code.toUpperCase());
  }
  bucket.queries++;
  if (!resolved.size || resolved.size < observed.size) bucket.unknown++;
  for (const region of regions) add(bucket.regions, region);
  for (const code of territories) add(bucket.territories, code);
}

function merge(total, bucket) {
  total.queries += bucket.queries;
  total.unknown += bucket.unknown;
  for (const key of ['regions', 'territories']) {
    for (const [code, hits] of Object.entries(bucket[key])) add(total[key], code, hits);
  }
}

// Separate best-effort projection. No ledger connection, DNS client, resolver or replay.
// Only IDs inserted in live pages since this process started can enter the projection.
export class ContinentRollups {
  constructor(file, { instance, maxPending, storageHealth, now = Date.now }) {
    this.instance = instance;
    this.maxPending = maxPending;
    this.now = now;
    this.started = now();
    this.storageHealth = storageHealth;
    this.pending = new Set();
    this.dirty = new Map();
    this.unsaved = new Map();
    this.cache = new Map();
    this.skipped = 0;
    this.failed = false;
    if (!Number.isSafeInteger(maxPending) || maxPending < 1 || typeof instance !== 'string' || !instance) {
      throw Error('Invalid continent projection settings');
    }
    this.checkStorage();
    this.db = new DatabaseSync(file);
    try {
      const page = this.db.prepare('PRAGMA page_size').get().page_size;
      this.db.exec(`PRAGMA busy_timeout=0;
        PRAGMA max_page_count=${Math.floor(32 * 1024 ** 2 / page)};
        CREATE TABLE IF NOT EXISTS region_minutes(
          slot INTEGER PRIMARY KEY, minute INTEGER UNIQUE NOT NULL, instance TEXT NOT NULL,
          counts TEXT NOT NULL CHECK(length(counts)<=8192)
        )`);
      this.read = this.db.prepare('SELECT counts FROM region_minutes WHERE minute=? AND instance=?');
      this.range = this.db.prepare(`SELECT minute,counts FROM region_minutes
        WHERE minute>=? AND minute<? AND instance=? ORDER BY minute LIMIT ${WEEK}`);
      this.write = this.db.prepare(`INSERT OR REPLACE INTO region_minutes VALUES (?,?,?,?)`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  checkStorage() {
    if (this.storageHealth && this.storageHealth.sample().state !== 'healthy') throw Error('Storage pressure');
  }

  admit(ids) {
    for (const id of ids) {
      if (this.pending.size < this.maxPending) this.pending.add(id);
      else this.skipped++;
    }
  }

  // This method runs only after a successful enrichment commit. Pending IDs are
  // deliberately volatile: after a crash, prefer missing coverage to double counting.
  record(events) {
    const minute = Math.floor(this.now() / MINUTE);
    this.flushClosed(minute);
    for (const event of events) {
      if (!this.pending.delete(event.id) || event.excluded) continue;
      const at = Math.floor(event.timestamp / MINUTE);
      if (event.timestamp < this.started || at < minute - 2 || at > minute) {
        this.skipped++;
        continue;
      }
      try {
        this.checkStorage();
        if (!this.dirty.has(at)) {
          const saved = this.read.get(at, this.instance);
          this.dirty.set(at, saved ? JSON.parse(saved.counts) : empty());
        }
        observe(this.dirty.get(at), event);
        this.unsaved.set(at, (this.unsaved.get(at) ?? 0) + 1);
      } catch {
        this.skipped++;
        this.failed = true;
      }
    }
  }

  // Reuse the collector's existing tick even when no further events arrive.
  // Late arrivals update a closed minute at most once per subsequent minute.
  flushClosed(minute = Math.floor(this.now() / MINUTE)) {
    if (minute === this.lastFlushMinute) return;
    this.lastFlushMinute = minute;
    this.flush(minute);
  }

  discardPending() {
    // M0 can prune unfinished rows and SQLite can then reuse their row IDs.
    this.skipped += this.pending.size;
    this.pending.clear();
  }

  flush(before = Infinity) {
    for (const [minute, bucket] of this.dirty) {
      if (minute === before) continue;
      try {
        this.checkStorage();
        this.write.run(minute % (WEEK + 1), minute, this.instance, JSON.stringify(bucket));
      } catch {
        this.skipped += this.unsaved.get(minute) ?? 0;
        this.failed = true;
      }
      this.dirty.delete(minute);
      this.unsaved.delete(minute);
    }
  }

  snapshot(window) {
    if (!Object.hasOwn(WINDOWS, window)) throw Error('Invalid continent window');
    const end = Math.floor(this.now() / MINUTE);
    const start = end - WINDOWS[window];
    const cached = this.cache.get(window);
    if (cached?.end === end) return cached.result;
    // Cache even a failed attempt for this UTC minute. Never serve a truncated ranking.
    this.cache.set(window, { end, result: null });
    const total = empty();
    let bytes = 0;
    for (const { minute, counts } of this.range.iterate(start, end, this.instance)) {
      if (this.dirty.has(minute)) continue;
      bytes += Buffer.byteLength(counts);
      if (bytes > MAX_BYTES) return null;
      merge(total, JSON.parse(counts));
    }
    for (const [minute, bucket] of this.dirty) {
      if (minute >= start && minute < end) merge(total, bucket);
    }
    const territories = Object.entries(total.territories).map(([code, hits]) => ({ code, hits })).sort(rank);
    const rows = Object.entries(total.regions).map(([code, hits]) => ({
      code, hits, territories: territories.filter(item => regionForTerritory(item.code) === code)
    })).sort(rank);
    const result = {
      window, unit: 'observed-continent-hit', fromMs: start * MINUTE, toMs: end * MINUTE,
      currentMinuteExcluded: true, coverage: 'partial', unobservedQueries: null,
      observedQueries: total.queries, unknownQueries: total.unknown,
      skippedSinceStart: this.skipped, storageErrorSinceStart: this.failed,
      totalHits: rows.reduce((sum, row) => sum + row.hits, 0), rows
    };
    this.cache.set(window, { end, result });
    return result;
  }

  close() {
    this.flush();
    this.db.close();
  }
}
