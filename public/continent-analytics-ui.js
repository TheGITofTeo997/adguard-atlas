import { bindGeographyPanel } from './country-analytics-ui.js';

const names = { '002': 'Africa', '019': 'Americas', '142': 'Asia', '150': 'Europe', '009': 'Oceania', '010': 'Antarctica' };
const territories = new Intl.DisplayNames('en', { type: 'region' });
const number = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const count = n => Number.isSafeInteger(n) && n >= 0;

function check(data, window) {
  if (data?.unit !== 'observed-continent-hit' || data.window !== window || data.coverage !== 'partial' ||
      data.unobservedQueries !== null || data.currentMinuteExcluded !== true || !count(data.toMs) ||
      data.toMs > 8_640_000_000_000_000 || !count(data.totalHits) || !count(data.observedQueries) ||
      !count(data.unknownQueries) || data.unknownQueries > data.observedQueries || !count(data.skippedSinceStart) ||
      !Array.isArray(data.rows) || data.rows.length > 6) throw Error('Invalid continent summary');
  const seen = new Set();
  let total = 0;
  for (const row of data.rows) {
    if (!Object.hasOwn(names, row.code) || !count(row.hits) || !row.hits || row.hits > data.observedQueries ||
        !Array.isArray(row.territories) || !row.territories.length || row.territories.length > 257 ||
        seen.has(row.code)) throw Error('Invalid continent');
    total += row.hits;
    seen.add(row.code);
    for (const item of row.territories) {
      if (!/^[A-Z]{2}$/.test(item.code) || !count(item.hits) || !item.hits || item.hits > row.hits ||
          seen.has(item.code)) throw Error('Invalid territory');
      seen.add(item.code);
    }
  }
  if (total !== data.totalHits) throw Error('Invalid total');
  return data;
}

function node(tag, label, style) {
  const element = document.createElement(tag);
  if (label) element.textContent = label;
  if (style) element.className = style;
  return element;
}

function render(target, data) {
  const list = node('ol', '', 'country-ranks region-ranking');
  for (const { code, hits, territories: items } of data.rows) {
    const row = node('li');
    const details = node('details');
    const summary = node('summary', names[code]);
    summary.append(node('span', number.format(hits) + ' / ' + percent.format(hits / data.totalHits)));
    details.append(summary);
    for (const item of items) {
      const pair = node('div', '', 'country-rank-head');
      const inspectable=document.getElementById('country-inspector')?.hidden === false;
      const link=node(inspectable ? 'button' : 'strong', territories.of(item.code) + ' (' + item.code + ')', inspectable ? 'link' : '');
      link.type='button';
      if(inspectable) link.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('atlas-inspect-country',{detail:item.code})));
      pair.append(link, node('span', number.format(item.hits)));
      details.append(pair);
    }
    const bar = node('div', '', 'country-share');
    const meter = node('meter');
    meter.setAttribute('aria-label', names[code] + ' share of continent hits');
    meter.max = data.totalHits;
    meter.value = hits;
    bar.append(meter);
    row.append(details, bar);
    list.append(row);
  }
  target.replaceChildren(
    node('p', number.format(data.totalHits) + ' continent hits through ' +
      new Date(data.toMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC (exclusive).'),
    data.rows.length ? list : node('p', 'No located hits in this window.'),
    node('p', 'Unknown or incomplete geography for ' + number.format(data.unknownQueries) + ' of ' +
      number.format(data.observedQueries) + ' eligible queries. Coverage is partial. Missed queries cannot be counted.', 'muted'),
    node('p', 'Expand a continent for territories. Each query counts once per distinct continent and territory. Shares use located continent hits. Blocked and inferred answers are excluded.', 'muted')
  );
  if (data.skippedSinceStart || data.storageErrorSinceStart) {
    target.append(node('p', 'Collection gaps since restart. Some observations could not be saved.', 'muted'));
  }
}

export function initContinentAnalytics() {
  return bindGeographyPanel('continent', '/api/v1/geography/continents', check, render);
}
