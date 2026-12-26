export class QueryTracker {
  constructor(limit = 2000) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new Error('Invalid query tracker budget');
    this.limit = limit;
    this.seen = new Set();
  }

  accept(queryId) {
    // Old servers omit queryId. Retain their existing per-message behavior.
    if (typeof queryId !== 'string' || !queryId || queryId.length > 256) return true;
    if (this.seen.has(queryId)) return false;
    this.seen.add(queryId);
    if (this.seen.size > this.limit) this.seen.delete(this.seen.values().next().value);
    return true;
  }
}
