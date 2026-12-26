// AdGuard Home FilteringReason is authoritative. A matched rule can also be an
// allowlist or rewrite, so rule presence alone never proves a block.
export function filteringReason(reason) {
  if (typeof reason !== 'string') return { category: 'unknown', known: false };
  if (reason.startsWith('Filtered')) return { category: 'blocked', known: true };
  if (reason === 'NotFilteredWhiteList') return { category: 'allowlisted', known: true };
  if (['Rewrite', 'RewriteEtcHosts', 'RewriteRule'].includes(reason)) {
    return { category: 'rewritten', known: true };
  }
  if (reason === 'NotFilteredNotFound') return { category: 'allowed', known: true };
  if (reason === 'NotFilteredError') return { category: 'filtering-error', known: true };
  return { category: 'unknown', known: false };
}

// Frozen compatibility component of the v1/v2 fingerprint. This reproduces the
// historical parser rather than classifying a query. Never use it for metrics.
export function legacyIdentityFiltered(log) {
  return Boolean((typeof log.reason === 'string' && log.reason.startsWith('Filtered')) ||
    log.rules?.length > 0 || log.rule?.length > 0);
}

export function upstreamTimingProvenance(entry) {
  if (entry.upstreamElapsed == null) return { source: 'unavailable', method: null };
  if (entry.cached) return { source: 'derived', method: 'cache-no-upstream' };
  return { source: 'estimated', method: entry.upstream ? 'legacy-ratio-0.85' : 'legacy-ratio-0.5' };
}
