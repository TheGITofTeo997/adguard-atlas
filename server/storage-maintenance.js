import { performance } from 'node:perf_hooks';

export class StorageMaintenance {
  constructor(store) {
    this.store = store;
    this.last = null;
    this.lastPruneAt = null;
    this.refreshLayout();
  }

  refreshLayout() {
    const db = this.store.db;
    this.layout = {
      pageSize: db.prepare('PRAGMA page_size').get().page_size,
      pages: db.prepare('PRAGMA page_count').get().page_count,
      freePages: db.prepare('PRAGMA freelist_count').get().freelist_count,
      reclaimMode: db.prepare('PRAGMA auto_vacuum').get().auto_vacuum === 2
        ? 'incremental' : 'offline-required'
    };
    return this.layout;
  }

  // Cooperative budget. Each SQLite call may exceed it on a slow filesystem.
  // A checkpoint never waits for an external reader to release its snapshot.
  run(policy, now = Date.now(), { maxPages = 64, budgetMs = 25 } = {}) {
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 256 ||
        !Number.isFinite(budgetMs) || budgetMs < 1 || budgetMs > 100) throw new Error('Invalid maintenance budget');
    const db = this.store.db;
    const started = performance.now();
    const report = { at: now, durationMs: 0, reclaimedPages: 0,
      checkpoint: null, prune: null, error: null };
    db.exec('PRAGMA busy_timeout=0');
    try {
      const health = this.store.storageHealth?.sample?.(now);
      if (health?.freeBytes != null && health.freeBytes < health.minFreeBytes) {
        // Even a checkpoint can grow the main file. Wait for the operator
        // to restore the reserved free space before writing to this volume.
        report.error = 'disk-free';
        return report;
      }
      report.checkpoint = { ...db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get() };
      if (this.lastPruneAt === null || now - this.lastPruneAt >= 60000) {
        report.prune = this.store.prune(policy, now);
        this.lastPruneAt = now;
      }
      const before = this.refreshLayout();
      if (before.reclaimMode === 'incremental' && before.freePages > 0) {
        let attempted = 0;
        while (attempted < Math.min(maxPages, before.freePages) && performance.now() - started < budgetMs) {
          const pages = Math.min(8, maxPages - attempted, before.freePages - attempted);
          db.exec(`PRAGMA incremental_vacuum(${pages})`);
          attempted += pages;
        }
        report.reclaimedPages = Math.max(0, before.pages - this.refreshLayout().pages);
      }
      // TRUNCATE with busy_timeout=0 returns busy instead of stalling ingestion.
      // It also checkpoints pages produced by pruning/incremental vacuum above.
      if (performance.now() - started < budgetMs) {
        report.checkpoint = { ...db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() };
      }
      return report;
    } catch (error) {
      this.store.storageHealth?.recordFailure?.(error, now);
      report.error = Number.isInteger(error.errcode) ? `sqlite-${error.errcode & 255}` : 'maintenance-failed';
      return report;
    } finally {
      db.exec('PRAGMA busy_timeout=1000');
      this.refreshLayout();
      this.store.storageHealth?.invalidate?.();
      report.durationMs = Math.round((performance.now() - started) * 100) / 100;
      this.last = report;
    }
  }
}
