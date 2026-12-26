import fs from 'node:fs';
import path from 'node:path';

// Atlas-owned optional databases only. Count existing files even when their
// feature flag is off; occupancy is independent of collection activity.
const PROJECTION_FILES = Object.freeze(['continents.sqlite', 'country-first-seen.sqlite', 'network-history.sqlite', 'segment-history.sqlite', 'client-history.sqlite', 'security-core.sqlite', 'security-alerts.sqlite', 'security-first-seen.sqlite']);
const SQLITE_FILES = Object.freeze({ dbBytes: '', walBytes: '-wal', shmBytes: '-shm', journalBytes: '-journal' });

function fileBytes(file) {
  try { return fs.statSync(file).size; }
  catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

export class StorageHealth {
  constructor(file, quotaBytes, minFreeBytes = 64 * 1024 ** 2) {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 1 ||
        !Number.isSafeInteger(minFreeBytes) || minFreeBytes < 0) throw new Error('Invalid storage budget');
    Object.assign(this, { file, quotaBytes, minFreeBytes });
    this.last = null;
    this.writeFailure = null;
  }

  sample(now = Date.now()) {
    // Sampling is shared by API and writers, at most once per second.
    if (this.last && now - this.last.sampledAt < 1000) return this.last;
    const dbBytes = fileBytes(this.file);
    const walBytes = fileBytes(this.file + '-wal');
    const shmBytes = fileBytes(this.file + '-shm');
    const journalBytes = fileBytes(this.file + '-journal');
    if (!this.inventory || now - this.inventory.at >= 60000) {
      this.inventory = this.sampleCopies(now);
    }
    const { backupBytes, compactionCopyBytes } = this.inventory;
    let freeBytes = null;
    try {
      const disk = fs.statfsSync(path.dirname(this.file));
      freeBytes = Number(disk.bavail) * Number(disk.bsize);
    } catch { /* Some filesystems do not expose this metric. */ }
    const ledgerBytes = dbBytes + walBytes + shmBytes + journalBytes;
    const directory = path.dirname(this.file);
    const projectionFiles = PROJECTION_FILES.filter(name => path.resolve(directory, name) !== path.resolve(this.file)).map(name => {
      const files = Object.fromEntries(Object.entries(SQLITE_FILES).map(([key, suffix]) => [key, fileBytes(path.join(directory, name + suffix))]));
      return { name, ...files, usedBytes: Object.values(files).reduce((total, bytes) => total + bytes, 0) };
    });
    const projectionBytes = projectionFiles.reduce((total, file) => total + file.usedBytes, 0);
    const usedBytes = ledgerBytes + projectionBytes;
    const fraction = usedBytes / this.quotaBytes;
    let state = 'healthy';
    let reason = null;
    if (fraction >= 0.95 || (freeBytes !== null && freeBytes < this.minFreeBytes)) {
      state = 'critical';
      reason = fraction >= 0.95 ? 'analytics-quota' : 'disk-free';
    } else if (fraction >= 0.8) {
      state = 'degraded';
      reason = 'analytics-quota';
    }
    const capacityReason = reason;
    if (this.writeFailure && state !== 'critical') {
      state = 'critical';
      reason = this.writeFailure.reason;
    }
    this.last = { state, reason, sampledAt: now, dbBytes, walBytes, shmBytes,
      journalBytes, ledgerBytes, projectionBytes, projectionFiles, usedBytes, quotaBytes: this.quotaBytes, freeBytes, minFreeBytes: this.minFreeBytes,
      capacityReason, writeFailure: this.writeFailure, backupBytes, compactionCopyBytes, tempBytes: null };
    return this.last;
  }

  invalidate() { this.last = null; }

  sampleCopies(at) {
    const directory = path.dirname(this.file);
    const prefix = path.basename(this.file);
    const handle = fs.opendirSync(directory);
    let backupBytes = 0;
    let compactionCopyBytes = 0;
    try {
      for (let count = 0; ; count++) {
        const entry = handle.readSync();
        if (!entry) return { at, backupBytes, compactionCopyBytes };
        if (count === 512) return { at, backupBytes: null, compactionCopyBytes: null };
        if (!entry.isFile()) continue;
        if (entry.name.startsWith(prefix + '.before-v')) backupBytes += fileBytes(path.join(directory, entry.name));
        if (entry.name.startsWith(prefix + '.compact-')) compactionCopyBytes += fileBytes(path.join(directory, entry.name));
      }
    } finally { handle.closeSync(); }
  }

  recordFailure(error, now = Date.now()) {
    const code = Number.isInteger(error.errcode) ? error.errcode & 255 : null;
    if (![8, 10, 11, 13, 14, 26].includes(code)) return;
    this.writeFailure = { reason: code === 13 ? 'sqlite-full' : 'sqlite-storage-error',
      code, since: this.writeFailure?.since ?? now, lastAt: now, retryAfter: now + 5000 };
    this.invalidate();
  }

  writeSucceeded() {
    if (!this.writeFailure) return;
    this.writeFailure = null;
    this.invalidate();
  }

  assertWritable(now = Date.now()) {
    const health = this.sample(now);
    const blocked = health.capacityReason === 'disk-free' ||
      (health.capacityReason === 'analytics-quota' && health.usedBytes / health.quotaBytes >= 0.95) ||
      (this.writeFailure && now < this.writeFailure.retryAfter);
    if (blocked) {
      const error = new Error(`Analytics storage critical: ${health.reason}`);
      error.code = 'ATLAS_STORAGE_PRESSURE';
      error.storageReason = health.reason;
      throw error;
    }
  }
}
