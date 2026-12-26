import {initBehavior} from './security-behavior-ui.js';
import { initSecurityFirstSeen } from './security-first-seen-ui.js';
import { initSegmentDashboard } from './segment-dashboard-ui.js';
import { initSegmentHistory } from './segment-history-ui.js';
import { initClientHistory } from './client-history-ui.js';
import { initSecurityAlerts } from './security-alert-ui.js';
import { initNetworkSegments } from './network-segments-ui.js';
import { AdaptiveVisualDetail, buildTrafficVolume, observedCellKey, volumeWidth, simplifyArcSegment, arcDetailPoints } from './traffic-visuals.js';
import { createMapSurface } from './map-surface.js';
import { canDrawObserved, classifyDnsOutcome, DNS_OUTCOMES } from './dns-outcome.js';
import { createGlobeExperience } from './globe-experience.js';
import { basemapController } from './offline-basemap.js';
import { initCountryFirstSeen } from './country-first-seen-ui.js';
import { initCountryInspector } from './country-inspector-ui.js';
import { initContinentAnalytics } from './continent-analytics-ui.js';
import { initGeographicHistory } from './geography-history-ui.js';
import { initNetworkCountries } from './network-countries-ui.js';
import { initCountryAnalytics } from './country-analytics-ui.js';
import { buildGeographyHeatmap, createGeographyHeatmap } from './geography-heatmap.js';
import { initHistoricalHeatmap } from './historical-heatmap-ui.js';
import { initNetworkHistory } from './network-history-ui.js';
import { initNetworkIntelligence } from './network-intelligence-ui.js';
import { initCountryWatchlist } from './country-watchlist-ui.js';
import { serializeLiveGeography } from './live-geography-export.js';
import { LiveGeographyQueries } from './live-geography-queries.js';
import { initLiveFilters } from './live-filters-ui.js';
import { compileGeographyEvaluation } from './geography-filters.js';
import { QueryTracker } from './query-tracker.js';
import * as maplibregl from '/vendor/maplibre-gl/maplibre-gl.mjs';
import { PRESETS, BASEMAP_URLS, TYPE_COLORS, DEFAULTS, loadSettings, saveSettings, typeKey, ClientColors } from './config.js';
import { initSettingsUI } from './settings-ui.js';

const $ = (id) => document.getElementById(id);
const EMPTY = { type: 'FeatureCollection', features: [] };
const LOCAL = /\.(local|lan|home|arpa|internal|localdomain)\.?$/i;

const settings = loadSettings();
const colors = new ClientColors();
const clients = new Map();          // ip -> { count, last }
const arcs = [];
const labels = new Set();
const queryTracker = new QueryTracker();
const liveLogEntries = new WeakMap();
const stats = { total: 0, blocked: 0, msSum: 0, msN: 0 };
let serverSource = null;
let lastStats = null;
let liveQueries = null;
let liveFiltersEnabled = false;
let segmentsEnabled = false, segmentReady = false, liveSegmentRows = [];
let liveTop = null;
let liveView = null;
let liveLogSignature = null;
let activeTab = 'domains';
let mapReady = false;
let geographyEnabled = false;
let inspectorEnabled = false;
let cinematicView = false;
let localGlobeOverride = false;
let firstConfig = true;
let serverArcCap = 1000;
let frameInterval = 1000 / 30;
let browserArcOmissions = 0, browserArcEvictions = 0, nextArcExpiry = Infinity;
let priorColorMode = 'type';
const arcCap = () => Math.min(settings.maxArcs, serverArcCap);
const adaptiveVisuals=new AdaptiveVisualDetail(),reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let visualDetail=adaptiveVisuals.reset(),volumeView=null;

/* ---------------- theme ---------------- */
function applyTheme() {
  const p = PRESETS[settings.preset] ?? PRESETS.midnight;
  const r = document.documentElement;
  const vars = { '--bg': p.bg, '--panel': p.panel, '--fg': p.fg, '--muted': p.muted, '--line': p.line, '--accent': settings.accent || p.accent };
  for (const [k, v] of Object.entries(vars)) r.style.setProperty(k, v);
  r.style.setProperty('--panel-alpha', settings.panelOpacity);
  r.style.setProperty('--blur', `${settings.blur}px`);
  r.dataset.theme = p.light ? 'light' : 'dark';
  r.dataset.side = settings.sidebar;
  const panelHidden = settings.sidebarHidden || cinematicView;
  r.dataset.panel = panelHidden ? 'hidden' : 'visible';
  $('panel').hidden = panelHidden;
  $('show-panel').hidden = !settings.sidebarHidden || cinematicView;
}

const styleUrl = () => {
  const key = settings.basemap === 'auto' ? (PRESETS[settings.preset]?.light ? 'light' : 'dark') : settings.basemap;
  return BASEMAP_URLS[key] ?? BASEMAP_URLS.dark;
};

/* ---------------- source location ---------------- */
function getSource() {
  const lat = Number.parseFloat(settings.srcLat);
  const lng = Number.parseFloat(settings.srcLng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  return serverSource ?? { lat: 20, lng: 0 };
}

/* ---------------- map ---------------- */
let currentStyle = null;
const {map,available:mapAvailable}=createMapSurface(maplibregl.Map,{ container: 'map', style: null, center: [10, 25], zoom: 1.6, attributionControl: { compact: true } },$('map'));
if(!mapAvailable){
 $('map').classList.add('map-unavailable');
 const note=document.createElement('p');note.textContent='Map unavailable in this browser. Live queries, filters and analytics remain available in the sidebar.';$('map').append(note);
 $('map-unavailable-notice').hidden=false;
 $('live-map-view').disabled=true;$('live-map-view').title='Map rendering is unavailable in this browser.';
}
const heatmapView=createGeographyHeatmap(map,{showGlow:()=>settings.glow>0});
let heatmapSelected=false,historicalHeatmap=null;
const selectBasemap = mapAvailable?basemapController(map, () => { mapReady = false; globeExperience.sync(); }):()=>{};
const globeExperience = createGlobeExperience(map, {
  isGlobe: () => mapAvailable && geographyEnabled && settings.globe,
  isReady: () => mapReady && map.getProjection()?.type === 'globe',
  isLocal: () => mapReady && Boolean(map.getSource('offline-land')),
  hasLocalOverride: () => localGlobeOverride,
  selectLocal: () => { localGlobeOverride = true; refreshBasemap(true); },
  restoreBasemap: () => { localGlobeOverride = false; refreshBasemap(true); },
  onCinematicChange: next => { cinematicView = next; applyTheme(); }
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

function fatal(msg) {
  $('spinner').hidden = true;
  $('loading-text').textContent = msg;
  $('loading').hidden = false;
}
const hideLoading = () => { $('loading').hidden = true; };
setTimeout(hideLoading, 8000); // never block the UI on slow basemap tiles

map.on('load', hideLoading);
map.on('idle', hideLoading);
map.on('error', (e) => {
  if (/webgl/i.test(String(e?.error?.message ?? ''))) fatal('WebGL2 is required to draw the map. Enable hardware acceleration or try another browser.');
});

map.on('click', 'dst', event => {
  if (!inspectorEnabled) return;
  const code = event.features?.find(feature => /^[A-Z]{2}$/.test(feature.properties?.countryCode))?.properties.countryCode;
  if (code) document.dispatchEvent(new CustomEvent('atlas-inspect-country', { detail: code }));
});

function dstLayer(id, filter, paint) { map.addLayer({ id, type: 'circle', source: 'atlas', filter, paint }); }

map.on('style.load', () => {
  map.addSource('atlas', { type: 'geojson', data: EMPTY });
  const is = (k) => ['==', ['get', 'k'], k];
  const line = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'arc-glow', type: 'line', source: 'atlas', filter: is('arc'), layout: line,
    paint: { 'line-color': ['get', 'c'], 'line-width': 8, 'line-blur': 4, 'line-opacity': ['*', ['get', 'o'], 0.35] } });
  map.addLayer({ id: 'arc-line', type: 'line', source: 'atlas', filter: is('arc'), layout: line,
    paint: { 'line-color': ['get', 'c'], 'line-width': 2, 'line-opacity': ['get', 'o'] } });
  dstLayer('dst', is('dst'), { 'circle-color': ['get', 'c'], 'circle-radius': ['get', 'r'], 'circle-opacity': ['get', 'o'], 'circle-blur': 0.3 });
  dstLayer('src-halo', is('src'), { 'circle-color': '#5b8cff', 'circle-radius': 16, 'circle-opacity': 0.2 });
  dstLayer('src', is('src'), { 'circle-color': '#ffffff', 'circle-radius': 5, 'circle-stroke-color': '#5b8cff', 'circle-stroke-width': 2 });
  applyArcPaint();
  applyProjection();
  if(heatmapSelected)heatmapView.mount();
  mapReady = true;
  globeExperience.sync();
});

function applyProjection() {
  try { map.setProjection({ type: settings.globe ? 'globe' : 'mercator' }); } catch { /* unsupported */ }
}

function applyArcPaint() {
  if (!map.getLayer('arc-line')) return;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b8cff';
  map.setPaintProperty('arc-line', 'line-width', settings.volumeArcs===true&&liveFiltersEnabled?['*',settings.arcWidth,['coalesce',['get','v'],1]]:settings.arcWidth);
  map.setPaintProperty('arc-glow', 'line-width', settings.arcWidth * 3 + settings.glow);
  map.setPaintProperty('arc-glow', 'line-blur', settings.glow);
  map.setLayoutProperty('arc-glow', 'visibility', !heatmapSelected && visualDetail.glow && settings.glow > 0 ? 'visible' : 'none');
  map.setPaintProperty('src', 'circle-stroke-color', accent);
  map.setPaintProperty('src-halo', 'circle-color', accent);
}

function refreshBasemap(force = false) {
  const u = styleUrl();
  if (!force && u === currentStyle) return;
  currentStyle = u;
  selectBasemap(u, u === BASEMAP_URLS.light || u === BASEMAP_URLS.voyager, localGlobeOverride);
}

/* ---------------- arcs ---------------- */
function arcPoints(a, b, n = 48) {
  let bl = b[0];
  while (bl - a[0] > 180) bl -= 360;
  while (bl - a[0] < -180) bl += 360;
  const dx = bl - a[0], dy = b[1] - a[1], k = settings.curve;
  const c = [(a[0] + bl) / 2 - dy * k, (a[1] + b[1]) / 2 + dx * k];
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1), u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * bl, u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
  });
}

function syncSegmentAvailability(){
 const ready=segmentsEnabled&&liveFiltersEnabled,changed=segmentReady!==ready;segmentReady=ready;
 $('segment-color-mode').hidden=!ready;const option=$('segment-color-option');option.hidden=option.disabled=!ready;
 $('live-segment-control').hidden=!ready;$('live-segment-instance-control').hidden=!ready;$('live-filter-form').elements.instance.disabled=!ready;const input=$('live-filter-form').elements.segment;input.disabled=!ready;
 if(changed&&liveQueries){clearLiveView();renderLiveSnapshot();for(const record of liveQueries.records.values())drawLiveRecord(record);}
 segmentDashboard.sync(ready);syncMode();
}
function colorMode() {
  if(segmentsEnabled&&liveFiltersEnabled&&settings.colorMode==='segment')return 'segment';
  if (geographyEnabled && settings.colorMode === 'outcome') return 'outcome';
  return settings.colorMode === 'client' ? 'client' : 'type';
}

function colorFor(mode, type, ip, outcome, assignment) {
  if(mode==='segment')return assignment?.color ?? '#94a3b8';
  if (mode === 'outcome') return DNS_OUTCOMES[outcome].color;
  return mode === 'client' ? colors.get(ip) : TYPE_COLORS[type] ?? TYPE_COLORS.other;
}
const dot = (coordinates, c, r, o, countryCode = null) => ({ type: 'Feature', properties: { k: 'dst', c, r, o, countryCode }, geometry: { type: 'Point', coordinates } });

let lastFrame = 0;
let idleSource = null;
let idleLocation = null;
function frame(now) {
  requestAnimationFrame(frame);
  if (!mapReady || now - lastFrame < frameInterval - 1 || heatmapSelected) return;
  lastFrame = now;syncVisualDetail();
  const src = map.getSource('atlas');
  if (!src) return;
  const s = getSource();
  const locationKey = `${s.lng},${s.lat}`;
  if (!arcs.length && idleSource === src && idleLocation === locationKey) return;
  idleSource = arcs.length ? null : src;
  idleLocation = locationKey;
  const life = settings.lifetime * 1000;
  const mode = colorMode();
  const features = [{ type: 'Feature', properties: { k: 'src' }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } }];

  nextArcExpiry=Infinity;
  for (let i = arcs.length - 1; i >= 0; i--) {
    const a = arcs[i];
    const p = (now - a.t0) / life;
    if (p >= 1) { arcs.splice(i, 1); continue; }
    nextArcExpiry=Math.min(nextArcExpiry,a.t0+life);
    const points=arcDetailPoints(a,visualDetail.stride),last=points.length-1;
    let head, tail, o = 1;
    if(visualDetail.static){head=1;tail=0;}
    else if (settings.anim === 'fade') { head = Math.min(1, p / 0.3); tail = 0; o = p < 0.5 ? 1 : Math.max(0, 1 - (p - 0.5) * 2); }
    else { head = p < 0.5 ? p * 2 : 1; tail = p < 0.5 ? 0 : (p - 0.5) * 2; }
    const c = colorFor(mode, a.type, a.ip, a.outcome, a.segmentAssignment);
    const seg = simplifyArcSegment(points,1,Math.floor(tail * last),Math.ceil(head * last) + 1);
    const v=settings.volumeArcs===true&&liveFiltersEnabled?volumeWidth(volumeView,a.cellKey):1;
    if (seg.length >= 2) features.push({ type: 'Feature', properties: { k: 'arc', c, o, v }, geometry: { type: 'LineString', coordinates: seg } });
    if (head >= 1) {
      if (!a.arrivedAt) { a.arrivedAt = now; showLabel(a, c); }
      const end = points[last];
      const base = settings.anim === 'fade' ? o : 1 - tail;
      features.push(dot(end, c, 2.5, base, a.countryCode));
      const q = Math.min(1, (now - a.arrivedAt) / 1200);
      if (settings.pulse && visualDetail.pulses && q < 1) features.push(dot(end, c, 3 + 10 * q, (1 - q) * 0.7 * base, a.countryCode));
    }
  }
  src.setData({ type: 'FeatureCollection', features });
}
if(mapAvailable)requestAnimationFrame(frame);

function showLabel(a, color) {
  if (heatmapSelected || !visualDetail.labels || !settings.labels || labels.size >= 12) return;
  const el = document.createElement('div');
  el.className = 'map-label';
  el.style.setProperty('--c', color);
  const d = document.createElement('b');
  d.textContent = a.domain;
  const where = document.createElement('span');
  where.textContent = [a.city, a.country].filter((x) => x && x !== 'Unknown').join(', ');
  el.append(d, where);
  const m = new maplibregl.Marker({ element: el, anchor: 'left', offset: [10, 0] }).setLngLat(a.pts.at(-1)).addTo(map);
  labels.add(m);
  setTimeout(() => { m.remove(); labels.delete(m); }, 2600);
}

/* ---------------- incoming data ---------------- */
function renderQuery(m, count = true, draw = true) {
  const d = m.data;
  if (!d || typeof d.domain !== 'string') return;
  if (settings.hideLocal && LOCAL.test(d.domain)) return;
  const ip = typeof d.clientIp === 'string' && d.clientIp ? d.clientIp : 'unknown';
  const type = typeKey(d.queryType);
  const outcome = classifyDnsOutcome(d);
  const mode = colorMode();
  if (count && queryTracker.accept(m.queryId)) {
    stats.total++;
    if (d.filtered) stats.blocked++;
    const ms = Number.parseFloat(d.elapsed);
    if (ms > 0) { stats.msSum += ms; stats.msN++; }
    const cl = clients.get(ip) ?? { count: 0, last: 0 };
    cl.count++; cl.last = Date.now();
    clients.set(ip, cl);
    if (clients.size > 300) clients.delete(clients.keys().next().value);
    colors.get(ip);
    addLog(d, colorFor(mode, type, ip, outcome, m.segmentAssignment), { type, ip, outcome, segmentAssignment:m.segmentAssignment });
  }

  if (!draw || !mapAvailable || heatmapSelected) return;
  const dest = m.destination;
  // Keep the bounded live tail during a style swap; do not replay expired arcs.
  if (!mapReady && arcs.length && performance.now() - arcs[0].t0 >= settings.lifetime * 1000) {
    const cutoff = performance.now() - settings.lifetime * 1000;
    const live = arcs.findIndex(a => a.t0 > cutoff);
    arcs.splice(0, live < 0 ? arcs.length : live);
  }
  const observed = canDrawObserved(d, dest, outcome);
  const drawable = mode === 'outcome' ? observed
    : dest && !d.filtered && Number.isFinite(dest.lat) && Number.isFinite(dest.lng) && Math.abs(dest.lat)<=90 && Math.abs(dest.lng)<=180;
  if (!drawable) return;
  if (arcs.length >= arcCap()) trimArcBudget();
  if (arcs.length >= arcCap()) {
    browserArcOmissions=Math.min(Number.MAX_SAFE_INTEGER,browserArcOmissions+1);
    return;
  }
  const s = getSource();
  arcs.push({ pts: arcPoints([s.lng, s.lat], [dest.lng, dest.lat]), type, ip, outcome, observed, segmentAssignment:m.segmentAssignment,
    cellKey:observedCellKey(m),countryCode: observed && typeof dest.geoSource === 'string' && dest.geoSource.trim() && /^[A-Z]{2}$/.test(dest.countryCode) ? dest.countryCode : null,
    queryId: m.queryId, domain: d.domain, city: dest.city, country: dest.country, t0: performance.now() });
  nextArcExpiry=Math.min(nextArcExpiry,arcs.at(-1).t0+settings.lifetime*1000);
}

function addLog(d, color, entry = null) {
  $('log-empty')?.remove();
  const row = document.createElement('div');
  row.className = d.filtered ? 'log-row is-blocked' : 'log-row';
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.style.setProperty('--c', color);
  tag.textContent = String(d.queryType || '?').slice(0, 8);
  const name = document.createElement('span');
  name.className = 'log-domain';
  name.textContent = d.domain;
  const meta = document.createElement('span');
  meta.className = 'log-meta';
  const legacyMeta = d.filtered ? 'blocked' : (d.clientIp || '');
  if (entry) liveLogEntries.set(row, { ...entry, tag, meta, legacyMeta });
  meta.textContent = entry && colorMode() === 'outcome' ? DNS_OUTCOMES[entry.outcome].label : legacyMeta;
  row.append(tag, name, meta);
  const log = $('log');
  log.prepend(row);
  while (log.children.length > 40) log.lastChild.remove();
}

function onMessage(m) {
  switch (m.type) {
    case 'connected':
      segmentsEnabled=m.config?.segmentsEnabled===true;syncNetworkSegments(segmentsEnabled);syncSegmentHistory(m.config?.segmentHistoryEnabled===true);syncClientHistory(m.config?.clientHistoryEnabled===true);syncBehavior(m.config?.behaviorEnabled===true,m.config?.behaviorInstance);syncSegmentAvailability();
      if (Number.isInteger(m.config?.maxConcurrentArcs)) {serverArcCap = Math.max(10, Math.min(1000, m.config.maxConcurrentArcs));trimArcBudget(true);renderArcBudget();}
      if ([30, 60].includes(m.config?.targetFps)) frameInterval = 1000 / m.config.targetFps;
      if (m.config?.source) {
        serverSource = m.config.source;
        if (firstConfig) {
          firstConfig = false;
          const s = getSource();
          map.easeTo({ center: [s.lng, Math.max(-50, Math.min(60, s.lat))], zoom: 1.8, duration: 1500 });
        }
      }
      break;
    case 'dns_query':
      if (!liveFiltersEnabled) renderQuery(m);
      else {
        const accepted=liveQueries.accept(m);
        if(accepted.state==='complete') drawLiveRecord(accepted.record);
      }
      break;
    case 'stats': lastStats = m.data; break;
    case 'error': addLog({ domain: String(m.message ?? 'Server error'), queryType: 'ERR', filtered: false }, '#f85149'); break;
  }
}

/* ---------------- websocket (auto-reconnect forever, back to login if session expired) ---------------- */
let retry = 0;
function setConn(state, text) { $('conn').dataset.state = state; $('conn').textContent = text; }

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  ws.onopen = () => { retry = 0; setConn('live', 'Live'); hideLoading(); };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m && typeof m === 'object' && m.type) onMessage(m);
  };
  ws.onclose = async () => {
    setConn('connecting', 'Reconnecting');
    try {
      const r = await fetch('/api/me', { credentials: 'same-origin' });
      if (r.status === 401) { location.href = '/login/'; return; }
    } catch { /* server down: keep retrying */ }
    retry++;
    setTimeout(connect, Math.min(1000 * 2 ** retry, 15000));
  };
}

/* ---------------- sidebar rendering ---------------- */
const clear = (el) => el.replaceChildren();

function renderLegend() {
  const box = $('legend');
  const mode = colorMode();
  if (mode !== 'client' && mode !== 'segment' && box.dataset.mode === mode) return;
  if(mode==='segment'){
   const signature=JSON.stringify(liveSegmentRows);if(box.dataset.mode===mode&&box.dataset.liveSignature===signature)return;
   box.dataset.mode=mode;box.dataset.liveSignature=signature;clear(box);
   for(const row of liveSegmentRows.slice(0,8)){const chip=document.createElement('span'),sw=document.createElement('i');chip.className='chip';sw.style.setProperty('--c',row.color);chip.append(sw,row.label+' · '+row.count+' queries');box.append(chip);}
   const note=document.createElement('span');note.className='outcome-note';note.textContent='Prepared source segment and configuration revision · top 8 · coverage partial. Missing metadata is unavailable, not Unassigned.';box.append(note);return;
  }
  const clientList=mode==='client'?[...clients].sort((a,b)=>b[1].last-a[1].last).slice(0,8):null;
  if(liveFiltersEnabled && mode==='client'){
    const signature=JSON.stringify(clientList.map(([ip,value])=>[ip,value.count,value.last]));
    if(box.dataset.mode===mode && box.dataset.liveSignature===signature)return;
    box.dataset.liveSignature=signature;
  }else delete box.dataset.liveSignature;
  box.dataset.mode = mode;
  clear(box);
  if (mode === 'outcome') {
    for (const { label, color } of Object.values(DNS_OUTCOMES)) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const swatch = document.createElement('i');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.setProperty('--c', color);
      chip.append(swatch, label);
      box.append(chip);
    }
    const note = document.createElement('span');
    note.className = 'outcome-note';
    note.textContent = 'Only observed answers with a location can draw an arc.';
    box.append(note);
    return;
  }
  if (mode === 'client') {
    const list = clientList;
    if (!list.length) { box.textContent = 'Waiting for clients…'; return; }
    for (const [ip, c] of list) {
      const row = document.createElement('div');
      row.className = 'leg-row';
      const sw = document.createElement('i'); sw.style.setProperty('--c', colors.get(ip));
      const name = document.createElement('span'); name.textContent = ip;
      const n = document.createElement('em'); n.textContent = c.count;
      row.append(sw, name, n);
      box.append(row);
    }
  } else {
    for (const [t, c] of Object.entries(TYPE_COLORS)) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const sw = document.createElement('i'); sw.style.setProperty('--c', c);
      chip.append(sw, t === 'other' ? 'Other' : t);
      box.append(chip);
    }
  }
}

function renderTop() {
  const box = $('top');
  const scoped=liveFiltersEnabled ? liveTop : lastStats;
  const src = { domains: scoped?.topQueriedDomains, blocked: scoped?.topBlockedDomains, clients: scoped?.topClients }[activeTab];
  const items = (Array.isArray(src) ? src : []).slice(0, 8).map((o) => Object.entries(o ?? {})[0]).filter(Boolean);
  if(liveFiltersEnabled){
    const signature=JSON.stringify([activeTab,items]);
    if(box.dataset.liveSignature===signature)return;
    box.dataset.liveSignature=signature;
  }else delete box.dataset.liveSignature;
  clear(box);
  if (!items.length) { box.textContent = 'No data yet…'; return; }
  const max = Math.max(...items.map(([, n]) => Number(n) || 0), 1);
  for (const [name, n] of items) {
    const row = document.createElement('div');
    row.className = 'top-row';
    row.style.setProperty('--w', `${Math.round(((Number(n) || 0) / max) * 100)}%`);
    if (activeTab === 'clients') { const sw = document.createElement('i'); sw.style.setProperty('--c', colors.get(name)); row.append(sw); }
    const label = document.createElement('span'); label.textContent = name;
    const count = document.createElement('em'); count.textContent = n;
    row.append(label, count);
    box.append(row);
  }
}

function renderSidebarStats(){
  $('s-active').textContent = arcs.length;
  $('s-total').textContent = stats.total.toLocaleString();
  $('s-blocked').textContent = stats.blocked.toLocaleString();
  $('s-blocked-l').textContent = stats.total ? `Blocked · ${Math.round((stats.blocked / stats.total) * 100)}%` : 'Blocked';
  $('s-ms').textContent = stats.msN ? Math.round(stats.msSum / stats.msN) : 0;
}

setInterval(() => {
  if(liveFiltersEnabled) renderLiveSnapshot();
  renderSidebarStats();
  renderLegend();
  renderArcBudget();renderVisualStatus();
  renderTop();
}, 1000);

/* ---------------- controls ---------------- */
function syncVisualDetail(){
 const next=adaptiveVisuals.update({enabled:settings.adaptiveArcs===true&&mapAvailable&&!heatmapSelected,
 active:arcs.length,cap:arcCap(),reducedMotion:reducedMotion.matches,now:performance.now()});
 if(next===visualDetail)return;
 visualDetail=next;
 if(!next.labels){labels.forEach(marker=>marker.remove());labels.clear();}
 applyArcPaint();renderVisualStatus();
}
function renderVisualStatus(){
 const target=$('traffic-visual-status');const messages=[];
 if(settings.volumeArcs===true){
  if(!mapAvailable||!liveFiltersEnabled)messages.push('Volume width unavailable: requires map rendering and Live view filters.');
  else if(heatmapSelected)messages.push('Volume width paused in heatmap view.');
  else if(!volumeView)messages.push('Volume width waiting for the retained live window.');
  else if(volumeView.state!=='ready')messages.push('Volume width exceeds the 512-cell budget; neutral widths are shown.');
  else messages.push('Volume width 1–3×: 0–'+volumeView.maxHits+' query hits per one-degree cell in the selected live window. Each query counts once per cell; not bandwidth or DNS query totals. Located '+volumeView.locatedQueries+'/'+volumeView.eligibleQueries+', unknown/incomplete '+volumeView.unknownQueries+'. Coverage partial. Pending groups '+volumeView.transport.pending+', omitted groups '+volumeView.transport.omitted+', incomplete groups '+volumeView.transport.incomplete+', evicted queries '+volumeView.transport.evicted+', unknown filter evidence '+volumeView.transport.unknown+'.');
 }
 if(settings.adaptiveArcs===true)messages.push(!mapAvailable?'Adaptive detail unavailable without map rendering.':heatmapSelected?'Adaptive arc detail paused in heatmap view.':
 visualDetail.reason==='reduced-motion'?'Reduced motion: static simplified arcs; pulses, labels and glow suspended.':
 visualDetail.level==='reduced'?'Reduced detail: arc occupancy reached 80% of the cap. Pulses, labels and glow suspended; geometry simplified. Restores after occupancy stays at or below 50% for 1.5s.':
 'Adaptive detail normal. Uses arc occupancy, not measured FPS or CPU.');
 const next=messages.join(' ');target.hidden=!messages.length;if(target.textContent!==next)target.textContent=next;
}
reducedMotion.addEventListener('change',()=>{syncVisualDetail();renderVisualStatus();});
function trimArcBudget(force=false){
 const now=performance.now(),life=settings.lifetime*1000;
 // A full buffer can reject thousands of attempts between frames. Sweep only
 // when a tracked expiry is due; profile/lifetime changes explicitly resample.
 if(force||now>=nextArcExpiry){
  nextArcExpiry=Infinity;
  for(let i=arcs.length-1;i>=0;i--){
   if(now-arcs[i].t0>=life)arcs.splice(i,1);
   else nextArcExpiry=Math.min(nextArcExpiry,arcs[i].t0+life);
  }
 }
 const excess=Math.max(0,arcs.length-arcCap());
 if(excess){
  arcs.splice(0,excess);browserArcEvictions=Math.min(Number.MAX_SAFE_INTEGER,browserArcEvictions+excess);
  labels.forEach(marker=>marker.remove());labels.clear();idleSource=null;
 }
}
function renderArcBudget() {
  const info = $('outcome-arc-budget');
  const show = mapAvailable && !heatmapSelected && (browserArcOmissions > 0 || browserArcEvictions > 0);
  info.hidden = !show;
  if (!show) return;
  const count = browserArcOmissions.toLocaleString('en');
  const message = `Browser arc cap ${arcCap()}: ${count} ${browserArcOmissions === 1 ? 'arc' : 'arcs'} omitted here; ${browserArcEvictions.toLocaleString('en')} active arcs removed by a lower limit. Visual draw attempts only; query totals are unchanged.`;
  if (info.textContent !== message) info.textContent = message;
}

function syncMode() {
  const mode = colorMode();
  for (const b of $('color-mode').children) b.classList.toggle('on', b.dataset.mode === mode);
  if (mode !== priorColorMode && (mode === 'outcome' || priorColorMode === 'outcome')) {
    if (mode === 'outcome') {
      for (let i = arcs.length - 1; i >= 0; i--) if (!arcs[i].observed) arcs.splice(i, 1);
      // Any in-progress text labels could refer to a destination inferred in a previous mode.
      for (const label of labels) label.remove();
      labels.clear();
    }
    for (const row of $('log').children) {
      const entry = liveLogEntries.get(row);
      if (!entry) continue;
      entry.tag.style.setProperty('--c', colorFor(mode, entry.type, entry.ip, entry.outcome, entry.segmentAssignment));
      entry.meta.textContent = mode === 'outcome' ? DNS_OUTCOMES[entry.outcome].label : entry.legacyMeta;
    }
  }
  priorColorMode = mode;
  renderLegend();
  renderArcBudget();
}

function onSettingChange(key) {
  saveSettings(settings);
  if(settings.volumeArcs!==true)volumeView=null;
  syncVisualDetail();
  if((key==='volumeArcs'||key==='colorMode')&&liveFiltersEnabled)renderLiveSnapshot();
  renderVisualStatus();
  applyTheme();
  if (key === 'preset' || key === 'basemap') refreshBasemap();
  if (key === 'globe') { applyProjection(); globeExperience.sync(); }
  if (key === 'colorMode') syncMode();
  if (key === 'maxArcs' || key === 'lifetime') {trimArcBudget(true);renderArcBudget();}
  if (mapReady) applyArcPaint();
}

for (const b of $('color-mode').children) {
  b.addEventListener('click', () => {
    if(b.dataset.mode==='segment'&&!(segmentsEnabled&&liveFiltersEnabled))return;
    if (b.dataset.mode === 'outcome' && !geographyEnabled) return;
    settings.colorMode = b.dataset.mode; onSettingChange('colorMode'); ui.refresh();
  });
}
for (const b of $('tabs').children) {
  b.addEventListener('click', () => {
    activeTab = b.dataset.tab;
    for (const x of $('tabs').children) x.classList.toggle('on', x === b);
    renderTop();
  });
}
$('btn-hide').addEventListener('click', () => { settings.sidebarHidden = true; onSettingChange('sidebarHidden'); });
$('show-panel').addEventListener('click', () => { settings.sidebarHidden = false; onSettingChange('sidebarHidden'); });
$('btn-logout').addEventListener('click', async () => {
  try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }); }
  finally { location.href = '/login/'; }
});

const ui = initSettingsUI({
  settings, defaults: DEFAULTS, presets: PRESETS,
  onChange: onSettingChange, getColorMode: colorMode,
  getVisualAvailability:()=>({volume:mapAvailable&&liveFiltersEnabled,adaptive:mapAvailable}),
  getServerSource: () => serverSource
});
$('btn-settings').addEventListener('click', () => ui.open());

applyTheme();
refreshBasemap();
syncMode();
function clearLiveView(){
  countryWatchlist.contextChanged(liveQueries?{queries:[...liveQueries.records.keys()].map(id=>({id}))}:undefined);
  arcs.length=0;labels.forEach(marker=>marker.remove());labels.clear();idleSource=null;
  queryTracker.seen.clear();clients.clear();Object.assign(stats,{total:0,blocked:0,msSum:0,msN:0});
  $('log').replaceChildren();liveTop=null;liveView=null;liveLogSignature=null;browserArcOmissions=0;browserArcEvictions=0;renderArcBudget();
}
function drawLiveRecord(record){
  if(heatmapSelected)return;
  if(settings.hideLocal&&LOCAL.test(record.query.domain))return;
  const filters=liveControls.get();if(!filters)return;filters.excludeLocal=settings.hideLocal;
  const match=compileGeographyEvaluation(filters)(record.query);
  if(match.state!=='match')return;
  const filtered=['country','asn','provider'].some(key=>Object.hasOwn(filters,key));
  const messages=filtered?match.matchingDestinationIndexes.map(index=>record.messages[index]):record.messages;
  const age=Date.now()-record.at;
  if(age>=settings.lifetime*1000)return;
  for(const message of messages){
    const before=arcs.length;renderQuery(message,false,true);
    if(arcs.length>before){arcs.at(-1).t0=performance.now()-Math.max(0,age);nextArcExpiry=Math.min(nextArcExpiry,arcs.at(-1).t0+settings.lifetime*1000);}
  }
}
function renderLiveSnapshot(){
  const filters=liveControls.get();if(!filters||!liveQueries)return;filters.excludeLocal=settings.hideLocal;
  const snapshot=liveQueries.snapshot(filters,{include:query=>!(settings.hideLocal&&LOCAL.test(query.domain))});
  const ids=new Set(snapshot.queries.map(row=>row.id));
  let removed=false;
  for(let i=arcs.length-1;i>=0;i--)if(!ids.has(arcs[i].queryId)){arcs.splice(i,1);removed=true;}
  if(removed){labels.forEach(marker=>marker.remove());labels.clear();idleSource=null;}
  clients.clear();Object.assign(stats,{total:0,blocked:0,msSum:0,msN:0});
  const domains=new Map(),blocked=new Map(),topClients=new Map();
  const add=(map,key)=>map.set(key,(map.get(key)||0)+1);
  for(const row of snapshot.queries){
    const data=row.messages[0].data;stats.total++;if(data.filtered)stats.blocked++;
    const elapsed=Number.parseFloat(data.elapsed);if(elapsed>0){stats.msSum+=elapsed;stats.msN++;}
    add(domains,data.domain);if(data.filtered)add(blocked,data.domain);add(topClients,data.clientIp||'unknown');
    clients.set(data.clientIp||'unknown',{count:topClients.get(data.clientIp||'unknown'),last:row.receivedAt});
  }
  const ranked=map=>[...map].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,8).map(([key,value])=>Object.fromEntries([[key,value]]));
  liveTop={topQueriedDomains:ranked(domains),topBlockedDomains:ranked(blocked),topClients:ranked(topClients)};
  if(segmentsEnabled){const segmentCounts=new Map();
  for(const row of snapshot.queries){const a=row.query.segmentAssignment,key=a?JSON.stringify([a.revision,a.segmentId]):'unavailable';const entry=segmentCounts.get(key)??{color:a?.color??'#94a3b8',label:a?a.name+' ('+(a.segmentId??'unassigned')+') · rev '+a.revision:'Segment unavailable',count:0};entry.count++;segmentCounts.set(key,entry);}
  liveSegmentRows=[...segmentCounts].sort((a,b)=>b[1].count-a[1].count||a[0].localeCompare(b[0])).map(([,row])=>row);}else liveSegmentRows=[];
  const logRows=snapshot.queries.slice(-40);
  const logSignature=JSON.stringify([colorMode(),logRows.map(row=>[row.id,row.messages[0].data.provenance])]);
  if(logSignature!==liveLogSignature){
    liveLogSignature=logSignature;
    $('log').replaceChildren();
    for(const row of logRows){
      const data=row.messages[0].data,ip=data.clientIp||'unknown',type=typeKey(data.queryType),outcome=classifyDnsOutcome(data);
      addLog(data,colorFor(colorMode(),type,ip,outcome,row.query.segmentAssignment),{type,ip,outcome,segmentAssignment:row.query.segmentAssignment});
    }
  }
  renderSidebarStats();renderLegend();renderTop();
  liveView={snapshot,filters,capturedAt:Date.now()};
  volumeView=settings.volumeArcs===true&&!heatmapSelected?buildTrafficVolume(snapshot):null;renderVisualStatus();
  liveControls.report(snapshot);
  networkIntelligence.update(snapshot);segmentDashboard.update(snapshot);
  countryWatchlist.update(snapshot,{allIds:liveQueries.records.keys()});
  if(heatmapSelected&&!historicalHeatmap){
    const heat=buildGeographyHeatmap(snapshot);heatmapView.update(heat);
    $('heatmap-legend').hidden=heat.state!=='ready';
    $('heatmap-status').textContent=heat.state==='ready'?
      heat.hits+' query-location cell hits · '+heat.data.features.length+' one-degree cells · max '+heat.maxHits+' hits/cell. Located '+heat.locatedQueries+'/'+heat.eligibleQueries+', unknown or incomplete '+heat.unknownQueries+'. Coverage partial. Colors show relative smoothed density 0–1, not query totals.':
      'Heatmap unavailable within the cell budget. Narrow the live filters.';
  }
}
function selectLiveMap(){
  historicalHeatmap=null;$('historical-map-banner').hidden=true;historicalHeatmapControls.clearSelection();
  heatmapSelected=liveFiltersEnabled&&$('live-map-view').value==='heatmap';
  arcs.length=0;idleSource=null;
  labels.forEach(marker=>marker.remove());labels.clear();
  if(heatmapSelected&&mapReady)heatmapView.mount();
  heatmapView.select(heatmapSelected);syncVisualDetail();renderVisualStatus();renderArcBudget();$('heatmap-status').hidden=!heatmapSelected;$('heatmap-legend').hidden=!heatmapSelected;
  if(liveFiltersEnabled){renderLiveSnapshot();if(!heatmapSelected)for(const record of liveQueries.records.values())drawLiveRecord(record);}
}
$('live-map-view').addEventListener('change',selectLiveMap);
$('historical-map-clear').addEventListener('click',selectLiveMap);
const liveControls=initLiveFilters(()=>{
  clearLiveView();
  if(liveFiltersEnabled && liveQueries){renderLiveSnapshot();for(const record of liveQueries.records.values())drawLiveRecord(record);}
}, {
  onExport(){
    if(!liveView){liveControls.error('No displayed live snapshot to export.');return;}
    try{
      const json=serializeLiveGeography({...liveView,providerGroups:networkIntelligence.groups(),watchedCountries:countryWatchlist.countries()});
      const url=URL.createObjectURL(new Blob([json],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='adguard-atlas-live-'+liveView.capturedAt+'.json';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch{liveControls.error('The displayed snapshot cannot be exported within the byte budget.');}
  },
  onInspect(){if(liveView?.filters.segment){liveControls.error('Segment scope is not stored in the ledger. This live selection cannot be copied to Inspector.');return;}if(liveView&&inspectorEnabled)document.dispatchEvent(new CustomEvent('atlas-inspect-filters',{detail:liveView.filters}));}
});

const countryWatchlist=initCountryWatchlist();
const networkIntelligence=initNetworkIntelligence();
const segmentDashboard=initSegmentDashboard(()=>networkIntelligence.groups());
const syncSegmentHistory=initSegmentHistory(()=>networkIntelligence.groups());
const syncBehavior=initBehavior();
const syncClientHistory=initClientHistory(()=>networkIntelligence.groups());
initSecurityAlerts();
initSecurityFirstSeen();
const historicalHeatmapControls=initHistoricalHeatmap({canShow:()=>mapAvailable,onClear:selectLiveMap,onShow(data){
 historicalHeatmap=data;heatmapSelected=true;arcs.length=0;idleSource=null;labels.forEach(marker=>marker.remove());labels.clear();
 heatmapView.update(data);if(mapReady)heatmapView.mount();heatmapView.select(true);
 $('heatmap-status').hidden=true;$('heatmap-legend').hidden=true;
 $('historical-map-label').textContent='Historical heatmap · '+data.window+' · '+new Date(data.fromMs).toISOString()+' → '+new Date(data.toMs).toISOString()+' · coverage '+data.coverage+' · filters '+JSON.stringify(Object.fromEntries(Object.entries(data.filters).filter(([key])=>!['fromMs','toMs','instance'].includes(key))))+' · live log and counters remain live';
 $('historical-map-banner').hidden=false;syncVisualDetail();renderVisualStatus();renderArcBudget();
}});
const syncNetworkSegments=initNetworkSegments();
const syncNetworkCountries=initNetworkCountries();
const syncNetworkHistory=initNetworkHistory(()=>networkIntelligence.groups());
const syncHistory=initGeographicHistory();
const syncContinents = initContinentAnalytics();
const syncInspector = initCountryInspector();
const syncFirstSeen=initCountryFirstSeen();
initCountryAnalytics((enabled, continents, inspector, live, firstSeen, networkHistory) => {
  syncNetworkCountries(networkHistory);
  syncNetworkHistory(networkHistory);historicalHeatmapControls.sync(networkHistory);
  syncFirstSeen(firstSeen);
  syncHistory(enabled);
  liveFiltersEnabled=Boolean(live);
  if(liveFiltersEnabled && !liveQueries)liveQueries=new LiveGeographyQueries();
  liveControls.sync(liveFiltersEnabled);syncSegmentAvailability();
  networkIntelligence.sync(liveFiltersEnabled);
  countryWatchlist.sync(liveFiltersEnabled);
  if(!liveFiltersEnabled){liveQueries=null;heatmapSelected=false;heatmapView.clear();$('live-map-view').value='arcs';}
  $('heatmap-status').hidden=!liveFiltersEnabled||!heatmapSelected;$('heatmap-legend').hidden=!liveFiltersEnabled||!heatmapSelected;
  inspectorEnabled = Boolean(inspector);
  syncInspector(inspector);
  $('live-inspect').hidden=!inspectorEnabled;
  syncContinents(continents);
  geographyEnabled = enabled;
  $('outcome-color-mode').hidden = !enabled;
  const option = $('outcome-color-option');
  option.hidden = option.disabled = !enabled;
  syncMode();
  if(mapReady)applyArcPaint();
  ui.refresh();
  globeExperience.sync();
});
connect();
if(!mapAvailable)hideLoading();
