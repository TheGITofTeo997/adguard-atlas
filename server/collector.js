export class Collector {
  constructor(client, store, { instance = 'default', pageSize = 500, pagesPerPoll = 2,
    backfillMs = 60 * 60 * 1000, overlapMs = 2000, liveWindowMs = 15_000, flushMs = 0,
    maxBufferedEvents = 2000, maxBufferedBytes = 4 * 1024 ** 2, onFlush = null } = {}) {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500 ||
        !Number.isInteger(pagesPerPoll) || pagesPerPoll < 1 || pagesPerPoll > 10 ||
        !Number.isFinite(backfillMs) || backfillMs < 0 || !Number.isFinite(overlapMs) || overlapMs < 0 ||
        !Number.isInteger(liveWindowMs) || liveWindowMs < 1 ||
        !Number.isInteger(flushMs) || flushMs < 0 || flushMs > 5000 ||
        !Number.isInteger(maxBufferedEvents) || maxBufferedEvents < pageSize ||
        !Number.isInteger(maxBufferedBytes) || maxBufferedBytes < 1 ||
        (onFlush !== null && typeof onFlush !== 'function')) {
      throw new Error('Invalid collector budget');
    }
    Object.assign(this, { client, store, instance, pageSize, pagesPerPoll, backfillMs, overlapMs,
      liveWindowMs, flushMs, maxBufferedEvents, maxBufferedBytes, onFlush });
    this.inFlight = false;
    this.pages = [];
    this.bufferedEvents = 0;
    this.bufferedBytes = 0;
    this.firstBufferedAt = null;
    this.stopping = false;
    this.idle = Promise.resolve();
    this.lastFlushError = null;
    this.storagePause = null;
    this.lastStorageRecovery = null;
    this.ownScanStarted = null;
    this.continuousThrough = null;
  }

  commit(pages, now) {
    const recovery = this.storagePause ? { from: this.storagePause.from, to: now,
      reason: 'storage-write-deferred', certainty: 'unknown' } : null;
    const committed = recovery ? pages.map(page => ({ ...page, state: { ...page.state,
      gaps: [...(page.state.gaps ?? []).filter(gap => gap.reason !== recovery.reason ||
        gap.from !== recovery.from), recovery].slice(-100) } })) : pages;
    try {
      const inserted = this.store.commitPages(this.instance, committed);
      if (recovery) this.lastStorageRecovery = recovery;
      this.storagePause = null;
      return inserted;
    } catch (error) {
      this.continuousThrough = this.ownScanStarted = null;
      this.storagePause = { from: this.storagePause?.from ?? now, lastAt: now,
        reason: error.storageReason ?? 'storage-write-failed', certainty: 'unknown' };
      throw error;
    }
  }

  flush(now = Date.now(), force = true) {
    if (!this.pages.length || (!force && now - this.firstBufferedAt < this.flushMs)) return 0;
    try {
      const inserted = this.commit(this.pages, now);
      this.pages = [];
      this.bufferedEvents = 0;
      this.bufferedBytes = 0;
      this.firstBufferedAt = null;
      this.lastFlushAt = now;
      this.lastFlushError = null;
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      return inserted;
    } catch (error) {
      this.lastFlushError = 'storage-write-failed';
      throw error;
    }
  }

  async close() {
    this.stopping = true;
    clearTimeout(this.flushTimer);
    try { this.flush(); }
    catch { /* Retain the batch and retry after the active request settles. */ }
    await this.idle;
    this.flush();
  }

  async poll(now = Date.now()) {
    if (this.inFlight || this.stopping) return { busy: true, inserted: 0 };
    this.inFlight = true;
    let release;
    this.idle = new Promise(resolve => { release = resolve; });
    let inserted = 0;
    try {
      try {
        this.store.storageHealth?.assertWritable(now);
      } catch (error) {
        this.storagePause = { from: this.storagePause?.from ?? now, lastAt: now,
          reason: error.storageReason ?? 'storage-write-failed', certainty: 'unknown' };
        throw error;
      }
      let anchoredHere = false;
      if (this.flushMs && !this.store.state(this.instance)) {
        // Establish the beginning of coverage durably before buffering the first
        // response. A crash during the first flush window can then catch up.
        this.commit([{ entries: [], state: { newScan: true, scan: null,
          watermark: this.storagePause?.from ?? now, coverage: 'initializing', gaps: [],
          coverageWindow: null } }], now);
        anchoredHere = true;
      }
      inserted += this.flush(now, false);
      for (let n = 0; n < this.pagesPerPoll; n++) {
        if (this.stopping) break;
        if (this.bufferedEvents + this.pageSize > this.maxBufferedEvents ||
            this.pages.length >= Math.ceil(this.maxBufferedEvents / this.pageSize)) {
          inserted += this.flush(now);
        }
        const previous = this.pages.at(-1)?.state ?? this.store.state(this.instance);
        const recoveryAtRequest = this.lastStorageRecovery;
        const newScan = !previous?.scan;
        const cutoff = Math.max(
          (previous?.watermark ?? now) - this.overlapMs, now - this.backfillMs
        );
        const prior = previous?.watermark;
        const live = Number.isFinite(prior) && prior === this.continuousThrough &&
          now >= prior && now - prior <= this.liveWindowMs;
        const mode = !Number.isFinite(prior) || anchoredHere || now < prior
          ? 'unknown' : (live ? 'live' : 'backfill');
        // A pre-upgrade scan has no acquisition mode; resume the same cursor as unknown.
        const stale = Number.isFinite(prior) && prior < now - this.backfillMs
          ? { from: prior, to: now - this.backfillMs } : null;
        const scan = previous?.scan ?? { started: now, cutoff, cursor: null, pages: 0, mode, stale };
        if (newScan) this.ownScanStarted = scan.started;
        const page = await this.client.getQueryLogPage({ olderThan: scan.cursor, limit: this.pageSize });
        const entries = page.entries;
        if (!Array.isArray(entries) || entries.length > this.pageSize || entries.some(
          entry => !Number.isFinite(Number(entry.timestamp)) || typeof entry.timestampRaw !== 'string'
        )) throw new Error('Invalid AdGuard query log page');

        const crossedCutoff = entries.some(entry => Number(entry.timestamp) < scan.cutoff);
        const atEnd = entries.length === 0 || !page.oldest;
        if (!crossedCutoff && !atEnd && page.oldest === scan.cursor) {
          throw new Error('AdGuard query log cursor did not advance');
        }
        const finished = crossedCutoff || atEnd;
        const gaps = [...(previous?.gaps ?? [])];
        const boundary = entries.at(-1);
        const repeatedBoundary = entries.length === this.pageSize && entries.length > 1 &&
          boundary.timestampRaw === entries.at(-2).timestampRaw;
        const uncertainBoundary = scan.uncertainBoundary || repeatedBoundary;
        if (repeatedBoundary && !gaps.some(gap => gap.reason === 'timestamp-boundary-unverified' &&
            gap.timestamp === boundary.timestampRaw)) {
          gaps.push({ from: Number(boundary.timestamp), to: Number(boundary.timestamp),
            timestamp: boundary.timestampRaw, reason: 'timestamp-boundary-unverified', certainty: 'unknown' });
        }
        if (newScan && stale) gaps.push({ ...stale, reason: 'backfill-budget' });
        // The oldest cursor is opaque and must be copied from AdGuard verbatim.
        // Reaching the log end cannot distinguish silence from upstream pruning.
        const accepted = entries.filter(entry => Number(entry.timestamp) >= scan.cutoff);
        const bytes = Buffer.byteLength(JSON.stringify(accepted));
        if (bytes > this.maxBufferedBytes) throw new Error('AdGuard page exceeds collector byte budget');
        if (this.bufferedBytes + bytes > this.maxBufferedBytes) inserted += this.flush(now);
        // A flush may have committed a recovery since we read the checkpoint.
        if (this.lastStorageRecovery !== recoveryAtRequest) gaps.push(this.lastStorageRecovery);
        const coverage = uncertainBoundary ? 'uncertain-timestamp-boundary'
          : (atEnd && !crossedCutoff ? 'unverified-upstream-end' : 'cursor-window');
        // This records what Atlas could attempt, not proof of complete upstream logs.
        // Persisted with raw rows and the cursor; existing coverage/gap fields stay compatible.
        const coverageStatus = uncertainBoundary || scan.cutoff > scan.started
          ? 'unknown' : (!finished ? 'in-progress' : (crossedCutoff ? 'bounded' : 'unknown'));
        this.pages.push({ entries: accepted, state: {
            newScan,
            watermark: finished ? scan.started : previous?.watermark ?? null,
            scan: finished ? null : { ...scan, pages: scan.pages + 1, cursor: page.oldest, uncertainBoundary },
            gaps: gaps.slice(-100), lastSuccess: now,
            coverage,
            coverageWindow: { mode: scan.mode ?? 'unknown', status: coverageStatus,
              from: scan.cutoff, to: scan.started, stale: scan.stale ?? null }
          } });
        if (this.firstBufferedAt === null) {
          this.firstBufferedAt = now;
          if (this.onFlush && this.flushMs && !this.stopping) this.flushTimer = setTimeout(() => {
            let failure = null;
            try { this.flush(); }
            catch (error) { failure = error; }
            this.onFlush(failure);
          }, Math.max(0, now + this.flushMs - Date.now()));
        }
        this.bufferedEvents += accepted.length;
        this.bufferedBytes += bytes;
        if (!this.flushMs || this.bufferedEvents >= this.maxBufferedEvents) inserted += this.flush(now);
        if (finished) {
          if (scan.started === this.ownScanStarted) this.continuousThrough = scan.started;
          this.ownScanStarted = null;
          break;
        }
      }
      return { busy: false, inserted };
    } catch (error) {
      this.continuousThrough = this.ownScanStarted = null;
      throw error;
    } finally {
      this.inFlight = false;
      release();
    }
  }
}
