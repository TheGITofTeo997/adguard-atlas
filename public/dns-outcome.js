// The DNS response outcome and whether a destination can be drawn are separate.
const FAILED = new Set([
  'FORMERR', 'SERVFAIL', 'NXDOMAIN', 'NOTIMP', 'REFUSED', 'YXDOMAIN', 'YXRRSET', 'NXRRSET',
  'NOTAUTH', 'NOTZONE', 'DSOTYPENI', 'BADVERS', 'BADSIG', 'BADKEY', 'BADTIME',
  'BADMODE', 'BADNAME', 'BADALG', 'BADTRUNC', 'BADCOOKIE'
]);
export const DNS_OUTCOMES = Object.freeze({
  observed: { label: 'Observed answer', color: '#41c9a1' },
  blocked: { label: 'Blocked', color: '#f87181' },
  failed: { label: 'DNS error', color: '#ffbd59' },
  unknown: { label: 'Unknown', color: '#a3a9c5' }
});

export function classifyDnsOutcome(data) {
  if (data.filtered === true || (data.filteringKnown === true && data.filteringCategory === 'blocked')) return 'blocked';
  const status = typeof data.status === 'string' ? data.status.toUpperCase() : '';
  if (FAILED.has(status)) return 'failed';
  if (status === 'NOERROR' && data.provenance === 'observed') return 'observed';
  return 'unknown';
}

export function canDrawObserved(data, destination, outcome = classifyDnsOutcome(data)) {
  return outcome !== 'blocked' && data.provenance === 'observed' &&
    Number.isFinite(destination?.lat) && Math.abs(destination.lat) <= 90 &&
    Number.isFinite(destination?.lng) && Math.abs(destination.lng) <= 180;
}
