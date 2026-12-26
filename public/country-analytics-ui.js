const ENDPOINT = '/api/v1/geography/countries';
const MIN_REFRESH_MS = 60_000;
const ROW_LIMIT = 20;
const WINDOWS = new Set(['24h', '7d']);
const number = new Intl.NumberFormat('en');
const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero' });
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
});

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const share = n => n === null || (Number.isFinite(n) && n >= 0 && n <= 1);
const validWindow = (w, baseline) => w && count(w.fromMs) && count(w.toMs) &&
  w.toMs <= 8_640_000_000_000_000 && w.toMs > w.fromMs && count(w.totalHits) &&
  count(w.knownGapCount) && (w.coverage === 'gapped' || w.coverage === baseline);

function check(data, expected) {
  if (data?.window !== expected || data.unit !== 'observed-country-hit' || data.unknownHits !== null ||
      data.currentMinuteExcluded !== true || !validWindow(data.current, 'partial') ||
      !validWindow(data.previous, 'unverified') || data.previous.toMs !== data.current.fromMs ||
      !Array.isArray(data.rows) || data.rows.length > ROW_LIMIT ||
      !data.rows.every(row => row && typeof row.country === 'string' && row.country.length > 0 &&
        row.country.length <= 160 && count(row.currentHits) && row.currentHits <= data.current.totalHits &&
        count(row.previousHits) && row.previousHits <= data.previous.totalHits && share(row.currentShare) &&
        share(row.previousShare) && row.deltaHits === row.currentHits - row.previousHits)) {
    throw new Error('Invalid country analytics response');
  }
  return data;
}

function totalsBlock(label, window) {
  const box = node('div');
  const times = node('p', `${time.format(window.fromMs)} to ${time.format(window.toMs)} UTC`, 'muted');
  const coverage = window.coverage === 'gapped'
    ? `Known coverage gaps: ${number.format(window.knownGapCount)}`
    : window.coverage === 'partial' ? 'Partial coverage' : 'Coverage unverified';
  box.append(node('dt', label), node('dd', number.format(window.totalHits)));
  const context = node('dd');
  context.className = 'country-context';
  times.title = 'The end of the range is excluded.';
  context.append(times, node('p', coverage, 'muted'));
  box.append(context);
  return box;
}

function shareBar(label, hits, part, total) {
  const row = node('div', undefined, 'country-share');
  const value = part === null ? 'share unavailable' : percent.format(part);
  row.append(node('span', label), node('span', `${number.format(hits)} · ${value}`));
  if (part !== null) {
    const meter = node('meter');
    meter.min = 0;
    meter.max = 1;
    meter.value = part;
    meter.setAttribute('aria-label', `${label}: ${number.format(hits)} of ${number.format(total)} observed country hits`);
    row.append(meter);
  }
  return row;
}

export function renderCountryAnalytics(target, response, window = response?.window) {
  if (!WINDOWS.has(window)) throw new Error('Invalid country analytics window');
  const data = check(response, window);
  const totals = node('dl', undefined, 'country-totals');
  totals.append(totalsBlock('Current country hits', data.current),
    totalsBlock('Previous country hits', data.previous));
  const help = node('p',
    'Shares use all observed, located country hits in each window, not just the countries shown. A DNS query may count in multiple countries. Blocked queries and inferred destinations are excluded.', 'muted');
  const unknown = node('p', 'Hits with unknown geography: unavailable. The current minute is excluded.', 'muted');
  const ranks = node('ol', undefined, 'country-ranks');
  ranks.setAttribute('aria-label', 'Ranking by current observed country hits');
  for (const [index, row] of data.rows.entries()) {
    const item = node('li');
    const head = node('div', undefined, 'country-rank-head');
    const delta = node('span', signed.format(row.deltaHits) + ' hits');
    delta.title = 'Change in observed hits compared with the previous window';
    head.append(node('strong', `${index + 1}. ${row.country}`), delta);
    item.append(head, shareBar('Current', row.currentHits, row.currentShare, data.current.totalHits),
      shareBar('Previous', row.previousHits, row.previousShare, data.previous.totalHits));
    ranks.append(item);
  }
  target.replaceChildren(totals, help, unknown, data.rows.length ? ranks :
    node('p', 'No observed country hits in this window. This does not establish that there was no DNS traffic.', 'muted'));
}

const options = method => ({ method, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });

// Each panel owns its cache, in-flight requests and refresh limits. Discovery is shared.
export function bindGeographyPanel(prefix, endpoint, check, render, onRevoke = () => {}, describeError = null, isSelected = () => true) {
  const panel = document.getElementById(prefix + '-analytics');
  const windowSelect = document.getElementById(prefix + '-window');
  const status = document.getElementById(prefix + '-analytics-status');
  const results = document.getElementById(prefix + '-analytics-results');
  const refresh = document.getElementById(prefix + '-refresh');
  if (!panel || !windowSelect || !status || !results || !refresh) return;
  let enabled = false;
  const attempts = new Map(), resolved = new Map(), pending = new Set();
  async function load(manual = false) {
    const window = windowSelect.value;
    if (!enabled || !panel.open || !WINDOWS.has(window) || !isSelected()) return;
    if (resolved.has(window)) render(results, resolved.get(window), window);
    else results.replaceChildren();
    refresh.disabled = pending.has(window);
    if (refresh.disabled) { status.textContent = 'Loading observed hits…'; return; }
    const now = performance.now();
    const remaining = MIN_REFRESH_MS - (now - (attempts.get(window) ?? Number.NEGATIVE_INFINITY));
    if (remaining > 0) {
      if (manual) status.textContent = `Try refreshing again in ${Math.ceil(remaining / 1000)} seconds.`;
      else status.textContent = resolved.has(window) ? '' : 'Results are unavailable. Try again in a minute.';
      return;
    }
    attempts.set(window, now);
    pending.add(window);
    refresh.disabled = true;
    status.textContent = 'Loading observed hits…';
    const isCurrent = () => enabled && panel.open && windowSelect.value === window;
    let failureText = 'Results are unavailable. Try again in a minute.';
    try {
      const result = await fetch(endpoint + '?window=' + encodeURIComponent(window), options('GET'));
      if (result.status === 401 || result.status === 403 || result.status === 404) {
        enabled = false;
        onRevoke();
        panel.hidden = true;
        panel.open = false;
        resolved.clear();
        results.replaceChildren();
        status.textContent = '';
        return;
      }
      if (!result.ok) {
        if (describeError) failureText = describeError((await result.json().catch(() => ({}))).error);
        throw new Error('Analytics unavailable');
      }
      const data = check(await result.json(), window);
      if (!enabled) return;
      resolved.set(window, data);
      if (isCurrent()) {
        render(results, data, window);
        status.textContent = '';
      }
    } catch {
      if (isCurrent()) status.textContent = resolved.has(window)
        ? 'Could not refresh. Showing the previous result. ' + (describeError ? failureText : '') : failureText;
    } finally {
      pending.delete(window);
      if (isCurrent()) refresh.disabled = false;
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open) void load(); });
  windowSelect.addEventListener('change', () => { void load(); });
  refresh.addEventListener('click', () => { void load(true); });
  return available => {
    enabled = Boolean(available);
    panel.hidden = !enabled;
    if (!enabled) {
      panel.open = false;
      resolved.clear();
      results.replaceChildren();
      status.textContent = '';
    } else if (panel.open) void load();
  };
}

export function initCountryAnalytics(onCapability = () => {}) {
  const sync = bindGeographyPanel('country', ENDPOINT, check, renderCountryAnalytics, () => onCapability(false),null,()=>!document.getElementById('country-observed-source')?.checked);
  if (!sync) return;
  void fetch(ENDPOINT, options('HEAD')).then(result => {
    const enabled = result.status === 204;
    onCapability(enabled, enabled && result.headers.get('X-Atlas-Continents') === '1', enabled && result.headers.get('X-Atlas-Inspector') === '1', enabled && result.headers.get('X-Atlas-Live-Filters') === '1', enabled && result.headers.get('X-Atlas-First-Seen') === '1', enabled && result.headers.get('X-Atlas-Network-History') === '1');
    sync(enabled);
  }).catch(() => { /* Keep feature undiscovered if the capability check fails. */ });
}
