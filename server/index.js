import { NetworkSegmentSettings } from './network-segment-settings.js';
import { registerNetworkSegmentRoutes } from './network-segment-routes.js';
import { DNSPoller } from './dns-poller.js';
import express from 'express';
import { WebSocketServer } from 'ws';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import AdGuardClient from './adguard-client.js';
import GeoService from './geo-service.js';
import { createAuth } from './auth.js';
import { createStore } from './store.js';
import { createSecurityRoutes } from './security.js';
import { HomepageMetrics, createHomepageHandler } from './homepage.js';
import { Collector } from './collector.js';
import { ResourceSettings, resourceSelection, resourceValues } from './resource-settings.js';
import { registerResourceRoutes } from './resource-routes.js';
import { registerNetworkHistoryRoutes } from './network-history-routes.js';
import { registerSegmentHistoryRoutes,segmentHistoryReadAllowed } from './segment-history-routes.js';
import { registerClientHistoryRoutes } from './client-history-routes.js';
import { registerSecurityAlertRoutes } from './security-alert-routes.js';
import {createSecurityRuntime} from './security-core-runtime.js';
import {createSecurityFirstSeenRuntime,firstSeenEnvironment} from './security-first-seen-runtime.js';
import {registerBehaviorRoutes} from './security-behavior-routes.js';
import {registerSecurityFirstSeenRoutes} from './security-first-seen-routes.js';
import { ClientMetadata } from './client-metadata.js';
import {ClientSourceAwareness} from './client-source-awareness.js';
import {registerClientSourceRoutes} from './client-source-routes.js';
import { registerClientMetadataRoutes } from './client-metadata-routes.js';
import { createClientNamesCapture } from './client-names-capture.js';
import { registerGeographicHistoryRoutes } from './geography-history.js';
import { registerGeographyRoutes, registerContinentRoutes, registerCountryFirstSeenRoutes } from './geography-routes.js';
import { createGeographyDetail } from './geography-detail.js';
import { registerGeographyDetailRoutes } from './geography-detail-routes.js';
import { StorageHealth } from './storage-health.js';
import { createLocalGeoProvider } from './local-geo-provider.js';

try { process.loadEnvFile(); } catch { /* no .env file: rely on real environment */ }

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parseEnvInt = (val) => val ? parseInt(val, 10) : undefined;

const MILAN = { lat: 45.4642, lng: 9.1900, city: 'Milan', country: 'Italy' };
const sourceLat = Number.parseFloat(process.env.SOURCE_LAT);
const sourceLng = Number.parseFloat(process.env.SOURCE_LNG);
const hasSourceCoordinates = Math.abs(sourceLat) <= 90 && Math.abs(sourceLng) <= 180;
const source = hasSourceCoordinates ? { lat: sourceLat, lng: sourceLng } : MILAN;

const store = createStore(process.env.NODE_ENV === 'test' ? null : (process.env.DATA_DIR || path.join(__dirname, '../data')));
const segmentsEnabled = process.env.ATLAS_SEGMENTS_ENABLED === 'true';
let segmentSettings = null;
if (segmentsEnabled) {
  try { segmentSettings = new NetworkSegmentSettings(store); }
  catch { console.warn('Segment configuration unavailable; check saved settings. Existing state was preserved.'); }
}
const resourceInitial = resourceSelection({
  profile: process.env.ATLAS_RESOURCE_PROFILE || 'balanced',
  mode: process.env.ATLAS_COLLECTION_MODE || 'live-only',
  overrides: Object.fromEntries([
    ['pollMs', process.env.POLL_INTERVAL_MS], ['cacheEntries', process.env.GEOIP_MAX_CACHE_SIZE],
    ['maxArcs', process.env.MAX_CONCURRENT_ARCS]
  ].filter(([, value]) => value !== undefined).map(([key, value]) => [key, Number(value)]))
});
const runningSelection = resourceSelection(store.data.resources?.selection ?? resourceInitial);
const runtimeResources = resourceValues(runningSelection);
const config = {
  inferDnsAnswers: process.env.ATLAS_INFER_DNS_ANSWERS === 'true',
  debugDns: process.env.ATLAS_DEBUG_DNS === 'true',
  port: parseEnvInt(process.env.PORT) || 8080,
  pollInterval: runtimeResources.pollMs,
  statsInterval: parseEnvInt(process.env.STATS_INTERVAL_MS) || 5000,
  maxProcessedIds: parseEnvInt(process.env.MAX_PROCESSED_IDS) || 1000,
  maxConcurrentArcs: runtimeResources.maxArcs,
  geoConcurrency: runtimeResources.geoConcurrency,
  maxConnections: parseEnvInt(process.env.MAX_WS_CONNECTIONS) || 50,
  nodeEnv: process.env.NODE_ENV || 'development'
};

if (!hasSourceCoordinates && (process.env.SOURCE_LAT || process.env.SOURCE_LNG)) {
  console.warn('⚠️  SOURCE_LAT / SOURCE_LNG incomplete or invalid: using Milan, Italy. Set them in .env or override the location in the UI settings.');
}

const requiredEnvVars = ['ADGUARD_URL', 'ADGUARD_USERNAME', 'ADGUARD_PASSWORD'];
const missingEnvVars = requiredEnvVars.filter(varName => !process.env[varName]?.trim());

if (missingEnvVars.length > 0) {
  console.error(`❌ Missing required environment variables: ${missingEnvVars.join(', ')}`);
  console.error('Please create a .env file with the required variables.');
  process.exit(1);
}

const adguardClient = new AdGuardClient(
  process.env.ADGUARD_URL,
  process.env.ADGUARD_USERNAME,
  process.env.ADGUARD_PASSWORD,
  { maxResponseBytes: parseEnvInt(process.env.ADGUARD_MAX_RESPONSE_BYTES) }
);

const geoMode = process.env.ATLAS_GEOIP_MODE || 'local';
if (!['local', 'remote', 'disabled'].includes(geoMode)) throw new Error('Invalid ATLAS_GEOIP_MODE');
const localProvider = geoMode === 'local' ? await createLocalGeoProvider({
  geographyFile: process.env.GEOIP_CITY_DB || process.env.GEOIP_COUNTRY_DB,
  asnFile: process.env.GEOIP_ASN_DB, cacheEntries: runtimeResources.cacheEntries
}) : null;
const geoService = new GeoService(source.lat, source.lng, {
  provider: localProvider, remoteEnabled: geoMode === 'remote',
  debugDns: process.env.ATLAS_DEBUG_DNS === 'true',
  apiUrl: process.env.GEOIP_API_URL,
  apiTimeout: parseEnvInt(process.env.GEOIP_API_TIMEOUT),
  maxRetries: parseEnvInt(process.env.GEOIP_MAX_RETRIES),
  retryDelay: parseEnvInt(process.env.GEOIP_RETRY_DELAY),
  maxCacheSize: runtimeResources.cacheEntries,
  maxRequestsPerMinute: parseEnvInt(process.env.GEOIP_MAX_REQUESTS_PER_MINUTE),
  minRequestDelay: parseEnvInt(process.env.GEOIP_MIN_REQUEST_DELAY),
  sourceCity: process.env.SOURCE_CITY || source.city,
  sourceCountry: process.env.SOURCE_COUNTRY || source.country
});

let dashboardPassword = process.env.DASHBOARD_PASSWORD;
if (!dashboardPassword) {
  dashboardPassword = crypto.randomBytes(12).toString('base64url');
  console.warn(`⚠️  DASHBOARD_PASSWORD not set. Temporary password for this run: ${dashboardPassword}`);
}
const dashboardUser = process.env.DASHBOARD_USER || 'admin';
const secureCookie = process.env.COOKIE_SECURE === 'true';
const auth = createAuth({
  user: dashboardUser,
  password: dashboardPassword,
  secret: process.env.SESSION_SECRET || store.sessionSecret(),
  secure: secureCookie
});
const security = createSecurityRoutes({ auth, store, user: dashboardUser });
const resourceSettings = new ResourceSettings(store, auth, resourceInitial);

const homepageToken = process.env.HOMEPAGE_API_TOKEN?.trim();
const homepageMetrics = homepageToken ? new HomepageMetrics() : null;
const collectionMode = runningSelection.mode;
if (!['live-only', 'continuous'].includes(collectionMode)) throw new Error('Invalid ATLAS_COLLECTION_MODE');
let analyticsStore = null;
let collector = null;
let storageHealth = null;
let maintenanceTimer = null;
let flushTimer = null;
if (collectionMode === 'continuous') {
  const { AnalyticsStore } = await import('./analytics-store.js');
  const analyticsFile = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'analytics.sqlite');
  storageHealth = new StorageHealth(analyticsFile, runtimeResources.databaseBytes, runtimeResources.minFreeBytes);
  analyticsStore = new AnalyticsStore(analyticsFile, {
    maxEvents: Number.MAX_SAFE_INTEGER, maxPending: runtimeResources.maxPending, storageHealth
  });
  collector = new Collector(adguardClient, analyticsStore, {
    pageSize: Math.min(500, runtimeResources.maxPending),
    liveWindowMs: Math.max(15_000, runtimeResources.pollMs * 3),
    flushMs: runtimeResources.flushMs, maxBufferedEvents: runtimeResources.maxPending,
    maxBufferedBytes: Math.min(64 * 1024 ** 2, Math.max(1024 ** 2, runtimeResources.maxPending * 1024)),
    onFlush: error => {
      if (error) console.error('Collector deadline flush failed:', error.message);
      poller.startEnrichment();
    }
  });
}


if (collector && process.env.ATLAS_GEOGRAPHY_ENABLED === 'true' && process.env.ATLAS_CONTINENTS_ENABLED === 'true') {
  try {
    const { ContinentRollups } = await import('./continent-rollups.js');
    const file = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'continents.sqlite');
    analyticsStore.continents = new ContinentRollups(file, {
      instance: collector.instance, maxPending: runtimeResources.maxPending, storageHealth
    });
  } catch {
    console.error('Continent projection unavailable at startup');
  }
}

if(collector&&process.env.ATLAS_GEOGRAPHY_ENABLED==='true'&&process.env.ATLAS_FIRST_SEEN_ENABLED==='true'){
  try{
    const {CountryFirstSeen}=await import('./country-first-seen.js');
    analyticsStore.firstSeen=new CountryFirstSeen(path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'country-first-seen.sqlite'),{
      instance:collector.instance,maxPending:runtimeResources.maxPending,storageHealth
    });
  }catch{console.error('First-seen projection unavailable at startup');}
}

if(collector&&process.env.ATLAS_GEOGRAPHY_ENABLED==='true'&&process.env.ATLAS_NETWORK_HISTORY_ENABLED==='true'){
 const {createNetworkCapture}=await import('./network-history-capture.js');
 analyticsStore.networkHistory=createNetworkCapture({file:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'network-history.sqlite'),
  instance:collector.instance,mode:collectionMode,enabled:true,geographyEnabled:true,maxPending:runtimeResources.maxPending,
  available:()=>storageHealth.sample().state==='healthy',
  storage:{analyticsFile:storageHealth.file,quotaBytes:storageHealth.quotaBytes,minFreeBytes:storageHealth.minFreeBytes}});
}

if(collector&&segmentSettings&&process.env.ATLAS_GEOGRAPHY_ENABLED==='true'&&process.env.ATLAS_SEGMENT_HISTORY_ENABLED==='true'){
 const {createSegmentCapture}=await import('./segment-history-capture.js');
 analyticsStore.segmentHistory=createSegmentCapture({file:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'segment-history.sqlite'),
  instance:collector.instance,mode:collectionMode,enabled:true,segmentsEnabled:true,geographyEnabled:true,maxPending:runtimeResources.maxPending,
  available:()=>storageHealth.sample().state==='healthy',
  storage:{analyticsFile:storageHealth.file,quotaBytes:storageHealth.quotaBytes,minFreeBytes:storageHealth.minFreeBytes}});
}
// Explicit opt-in stores source IP and DNS questions; independent of geography/segment previews.
if(collector&&process.env.ATLAS_CLIENT_HISTORY_ENABLED==='true'){
 const {createClientCapture}=await import('./client-history-capture.js');
 analyticsStore.clientHistory=createClientCapture({file:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'client-history.sqlite'),
  instance:collector.instance,mode:collectionMode,enabled:true,maxPending:runtimeResources.maxPending,
  available:()=>storageHealth.sample().state==='healthy',
  storage:{analyticsFile:storageHealth.file,quotaBytes:storageHealth.quotaBytes,minFreeBytes:storageHealth.minFreeBytes}});
}
let clientMetadata=null;
let clientSources=null;
if(analyticsStore?.clientHistory){try{clientSources=new ClientSourceAwareness(store,collector.instance,{canWrite:()=>storageHealth.sample().state==='healthy'});}catch{console.error('Client source declarations unavailable');}}
if(analyticsStore?.clientHistory){try{clientMetadata=new ClientMetadata(store,collector.instance,{namesEnabled:process.env.ATLAS_CLIENT_NAMES_ENABLED==='true'});}catch{console.error('Client metadata unavailable');}}
const clientNames=createClientNamesCapture({enabled:process.env.ATLAS_CLIENT_NAMES_ENABLED==='true',mode:collectionMode,metadata:clientMetadata,
 settingsFile:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'atlas.json'),
 available:({final=false}={})=>storageHealth?.sample().state==='healthy'&&(final||!collector.stopping&&!analyticsStore.pendingEvents&&!poller.enrichmentInFlight)});
if(clientNames)adguardClient.queryLogObserver=rows=>clientNames.observePage(rows);
config.liveFiltersEnabled = Boolean(collector && process.env.ATLAS_GEOGRAPHY_ENABLED === 'true' && process.env.ATLAS_LIVE_FILTERS_ENABLED === 'true');
if(analyticsStore)analyticsStore.trackAcquisitionModes=config.liveFiltersEnabled;
const inspectorEnabled = Boolean(collector && process.env.ATLAS_GEOGRAPHY_ENABLED === 'true' && process.env.ATLAS_INSPECTOR_ENABLED === 'true');
const geographyDetail = inspectorEnabled ? createGeographyDetail({
  file: path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'analytics.sqlite'),
  enabled: true, mode: collectionMode,
  available: () => storageHealth.sample().state === 'healthy' && !analyticsStore.pendingEvents && !collector.bufferedEvents
}) : null;
if (analyticsStore) { analyticsStore.inspectorEnabled = inspectorEnabled; analyticsStore.liveFiltersEnabled = config.liveFiltersEnabled; }

const app = express();
const server = http.createServer(app);
config.segmentSettings = segmentSettings;
const poller = new DNSPoller(adguardClient, geoService, config, homepageMetrics, collector, analyticsStore);
const securityRuntime=createSecurityRuntime({enabled:process.env.ATLAS_SECURITY_CORE_ENABLED==='true',behavior:process.env.ATLAS_SECURITY_BEHAVIOR_ENABLED==='true',mode:collectionMode,store:analyticsStore,collector,
 file:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'security-core.sqlite'),storageHealth,resources:runtimeResources,getEnrichment:()=>poller.enrichmentInFlight});
const firstSeenRuntime=createSecurityFirstSeenRuntime({...firstSeenEnvironment(process.env),mode:collectionMode,store:analyticsStore,collector,core:securityRuntime,
 file:path.join(process.env.DATA_DIR||path.join(__dirname,'../data'),'security-first-seen.sqlite'),storageHealth,resources:runtimeResources,getEnrichment:()=>poller.enrichmentInFlight});
if(firstSeenRuntime&&securityRuntime)securityRuntime.controller.onSettled=()=>firstSeenRuntime.requestTick();

if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp);
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      styleSrcAttr: ["'unsafe-inline'"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'", "https://demotiles.maplibre.org", "https://basemaps.cartocdn.com", "https://*.basemaps.cartocdn.com"],
      imgSrc: ["'self'", "data:", "blob:", "https://demotiles.maplibre.org", "https://basemaps.cartocdn.com", "https://*.basemaps.cartocdn.com"],
      workerSrc: ["'self'", "blob:"],
      childSrc: ["'self'", "blob:"],
      upgradeInsecureRequests: null
    }
  },
  crossOriginEmbedderPolicy: false,
  strictTransportSecurity: secureCookie
}));

// Health check: unauthenticated and outside the rate limiter (used by Docker)
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.nodeEnv === 'production' ? 300 : 1000,
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false
});
app.use(limiter);
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

security.publicRoutes(app);
app.get('/api/homepage', createHomepageHandler(homepageToken, analyticsStore || homepageMetrics));

app.get('/atlas-mark.svg', (req, res) => res.sendFile(path.join(__dirname, '../public/atlas-mark.svg')));

// Login page is public; everything below it requires a session
app.use('/login', express.static(path.join(__dirname, '../login')));
app.use(auth.require);
security.protectedRoutes(app);
const storageSnapshot = () => storageHealth ? { ...storageHealth.sample(),
  layout: analyticsStore.maintenance.layout, maintenance: analyticsStore.maintenance.last,
  lastPrune: analyticsStore.lastPrune ?? null, normalization: analyticsStore.normalization } : null;
registerNetworkSegmentRoutes(app, { enabled: segmentsEnabled, settings: segmentSettings, json: express.json({ limit: '36kb', inflate: false }) });
registerResourceRoutes(app, resourceSettings, storageSnapshot, () => geoService.getStats());
registerGeographyRoutes(app, {
  enabled: process.env.ATLAS_GEOGRAPHY_ENABLED === 'true',
  analyticsStore,
  instance: collector?.instance
});

registerGeographicHistoryRoutes(app,{enabled:process.env.ATLAS_GEOGRAPHY_ENABLED === 'true',analyticsStore,instance:collector?.instance,
  canRead:()=>storageHealth.sample().state === 'healthy' && !analyticsStore.pendingEvents && !collector.bufferedEvents});
registerNetworkHistoryRoutes(app,{capture:analyticsStore?.networkHistory,instance:collector?.instance,json:express.json({limit:'24kb'}),
 canRead:()=>storageHealth.sample().state==='healthy'&&!analyticsStore.pendingEvents&&!collector.bufferedEvents});
registerSegmentHistoryRoutes(app,{capture:analyticsStore?.segmentHistory,json:express.json({limit:'24kb',inflate:false}),
 canRead:()=>segmentHistoryReadAllowed({healthy:storageHealth.sample().state==='healthy',pendingEvents:analyticsStore.pendingEvents,enrichmentInFlight:poller.enrichmentInFlight,
  bufferedEvents:collector.bufferedEvents,bufferedBytes:collector.bufferedBytes,maxBufferedEvents:collector.maxBufferedEvents,maxBufferedBytes:collector.maxBufferedBytes,flushError:collector.lastFlushError,stopping:collector.stopping})});
registerClientMetadataRoutes(app,{enabled:Boolean(analyticsStore?.clientHistory),metadata:clientMetadata,json:express.json({limit:'2kb',inflate:false})});
registerSecurityAlertRoutes(app,{enabled:Boolean(securityRuntime),service:securityRuntime?.capture.service,recovery:securityRuntime,instance:collector?.instance,
 canRead:()=>securityRuntime?.canRead()===true,canWrite:()=>securityRuntime?.canRead()===true,status:options=>securityRuntime?.status(options),json:express.json({limit:'8kb',inflate:false})});
registerBehaviorRoutes(app,{runtime:securityRuntime,instance:collector?.instance,json:express.json({limit:'2kb',inflate:false})});
registerSecurityFirstSeenRoutes(app,{runtime:firstSeenRuntime,json:express.json({limit:'2kb',inflate:false})});
registerClientSourceRoutes(app,{enabled:Boolean(analyticsStore?.clientHistory),sources:clientSources,json:express.json({limit:'2kb',inflate:false})});
registerClientHistoryRoutes(app,{capture:analyticsStore?.clientHistory,metadata:clientMetadata,sources:clientSources,json:express.json({limit:'24kb',inflate:false}),
 canRead:()=>segmentHistoryReadAllowed({healthy:storageHealth.sample().state==='healthy',pendingEvents:analyticsStore.pendingEvents,enrichmentInFlight:poller.enrichmentInFlight,
  bufferedEvents:collector.bufferedEvents,bufferedBytes:collector.bufferedBytes,maxBufferedEvents:collector.maxBufferedEvents,maxBufferedBytes:collector.maxBufferedBytes,flushError:collector.lastFlushError,stopping:collector.stopping})});
registerContinentRoutes(app, analyticsStore?.continents);
registerCountryFirstSeenRoutes(app,analyticsStore?.firstSeen);
registerGeographyDetailRoutes(app, { service: geographyDetail, instance: collector?.instance });

app.get('/api/me', (req, res) => res.status(204).end());
app.get('/api/v1/system', (req, res) => {
  res.json({
    process: { uptimeSeconds: process.uptime(), rssBytes: process.memoryUsage.rss(), cpuMicros: process.cpuUsage() },
    enrichment: geoService.getStats(),
    storage: storageSnapshot(),
    networkHistory: analyticsStore?.networkHistory?.stats() ?? null,
    segmentHistory: analyticsStore?.segmentHistory?.stats() ?? null,
    clientHistory: analyticsStore?.clientHistory?.stats() ?? null,
    clientNames: clientNames?{...clientNames.stats(),observerErrors:adguardClient.queryLogObserverErrors}:null,
    upstream: poller.upstreamSnapshot(),
    collector: {
      mode: collectionMode,
      checkpoint: collector ? analyticsStore.state(collector.instance) : null,
      enrichmentInFlight: poller.enrichmentInFlight,
      lastEnrichmentSuccess: poller.lastEnrichmentSuccess ?? null,
      lastEnrichmentFailure: poller.lastEnrichmentFailure ?? null,
      bufferedEvents: collector?.bufferedEvents ?? 0,
      persistedEvents: analyticsStore?.eventCount ?? null,
      pendingEvents: analyticsStore?.pendingEvents ?? null,
      bufferedBytes: collector?.bufferedBytes ?? 0,
      lastFlushAt: collector?.lastFlushAt ?? null,
      flushError: collector?.lastFlushError ?? null,
      storagePause: collector?.storagePause ?? null,
      lastStorageRecovery: collector?.lastStorageRecovery ?? null,
      active: poller.dnsPollingInterval !== null,
      inFlight: poller.dnsPollInFlight,
      lastPollSuccess: poller.lastPollSuccess,
      lastPollFailure: poller.lastPollFailure
    },
    live: { clients: poller.activeConnections.size, skippedMessages: poller.skippedLiveMessages }
  });
});
app.use('/vendor/maplibre-gl', express.static(path.join(__dirname, '../node_modules/maplibre-gl/dist'), {
  setHeaders: (res, file) => { if (file.endsWith('.mjs')) res.type('text/javascript'); }
}));
app.use(express.static(path.join(__dirname, '../public')));

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });

// Authenticate the WebSocket upgrade: valid session cookie + same-origin
// (prevents cross-site WebSocket hijacking and anonymous LAN access).
server.on('upgrade', (req, socket, head) => {
  let originOk = true;
  if (req.headers.origin) {
    try { originOk = new URL(req.headers.origin).host === req.headers.host; } catch { originOk = false; }
  }
  const pathOk = (req.url || '').split('?')[0] === '/ws';
  if (!pathOk || !originOk || !auth.fromReq(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws, req) => {
  const clientIp = req.socket.remoteAddress;

  // Cap concurrent connections to prevent resource-exhaustion DoS
  if (poller.activeConnections.size >= config.maxConnections) {
    console.warn(`🚫 Connection from ${clientIp} rejected: max connections (${config.maxConnections}) reached`);
    ws.close(1013, 'Server at capacity, try again later');
    return;
  }

  console.log(`✅ Client connected from ${clientIp} (Total: ${poller.activeConnections.size + 1})`);

  poller.addConnection(ws);
  poller.startPolling();

  ws.on('close', () => {
    console.log(`❌ Client disconnected from ${clientIp} (Total: ${poller.activeConnections.size - 1})`);
    poller.removeConnection(ws);
    poller.stopPolling();
  });

  ws.on('error', (error) => {
    // 'error' is always followed by 'close', so removeConnection/stopPolling run twice — harmless for Set
    console.error(`WebSocket error from ${clientIp}:`, error.message);
    poller.removeConnection(ws);
    poller.stopPolling();
  });

  ws.send(JSON.stringify({
    type: 'connected',
    message: 'Connected to AdGuard Atlas Server',
    config: {
      pollInterval: config.pollInterval,
      maxConcurrentArcs: config.maxConcurrentArcs,
      segmentsEnabled: Boolean(segmentSettings),
      segmentHistoryEnabled: Boolean(analyticsStore?.segmentHistory),
      clientHistoryEnabled: Boolean(analyticsStore?.clientHistory),
      ...(securityRuntime?.behaviorEnabled?{behaviorEnabled:true,behaviorInstance:collector.instance}:{}),
      targetFps: runningSelection.profile === 'eco' ? 30 : 60,
      source: geoService.getSource()
    }
  }));
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(signal + ' received. Closing gracefully...');
  poller.shutdown();
  clearInterval(maintenanceTimer);
  clearInterval(flushTimer);
  const forced = setTimeout(() => {
    console.error('Forced shutdown; uncommitted collection will resume from the saved checkpoint');
    process.exit(1);
  }, 10000);
  wss.close();
  const httpClosed = new Promise(resolve => server.close(resolve));
  const results = await Promise.allSettled([collector?.close(), poller.enrichmentTask, geographyDetail?.close(), httpClosed]);
  let exitCode = 0;
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('Shutdown flush failed:', result.reason?.message || 'unknown error');
      exitCode = 1;
    }
  }
  try { clientNames?.close(); }catch{console.error('Client names final flush failed');exitCode=1;}
  try { await analyticsStore?.networkHistory?.close(); }
  catch(error){console.error('Network capture close failed:',error.message);exitCode=1;}
  try { const result=await analyticsStore?.segmentHistory?.close();if(result?.error)exitCode=1; }
  catch{console.error('Segment history close failed');exitCode=1;}
  try { const result=await analyticsStore?.clientHistory?.close();if(result?.error)exitCode=1; }
  catch{console.error('Client history close failed');exitCode=1;}
  try { const result=await securityRuntime?.close();if(result?.error||result?.captureIncomplete)exitCode=1; }
  catch{console.error('Security capture close failed');exitCode=1;}
  try { const result=await firstSeenRuntime?.close();if(result?.error||result?.captureIncomplete)exitCode=1; }
  catch{console.error('First Seen capture close failed');exitCode=1;}
  try { analyticsStore?.close(); }
  catch (error) { console.error('Analytics close failed:', error.message); exitCode = 1; }
  clearTimeout(forced);
  process.exit(exitCode);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

export { DNSPoller };

if (process.env.NODE_ENV !== 'test') {
  server.listen(config.port, () => {
    poller.startPolling();
    if (collector) flushTimer = setInterval(() => {
      try {
        collector.flush(Date.now(), false);
        if (analyticsStore.continents) analyticsStore.projectContinents('flushClosed');
        if(analyticsStore.firstSeen)analyticsStore.projectFirstSeen('flushClosed');
        if(analyticsStore.networkHistory)analyticsStore.projectNetwork('flushClosed');
        if(analyticsStore.segmentHistory)analyticsStore.projectSegments('flushClosed');
        if(analyticsStore.clientHistory)analyticsStore.projectClients('flushClosed');
        if(analyticsStore.securityCore?.controller)analyticsStore.securityCore.controller.requestTick();
        else if(analyticsStore.securityCore)analyticsStore.projectSecurity('flushClosed');
        if(!securityRuntime)firstSeenRuntime?.requestTick();
        clientNames?.tick();
      } catch (error) {
        console.error('Collector flush failed:', error.message);
      } finally {
        poller.startEnrichment();
      }
    }, Math.min(runtimeResources.flushMs, 1000));
    if (analyticsStore) maintenanceTimer = setInterval(() => {
      try {
        analyticsStore.maintenance.run({ ...runtimeResources, pruningEnabled: runningSelection.pruningEnabled });
      } catch (error) {
        console.error('Analytics maintenance failed:', error.message);
      }
    }, 15000);
    const { city: sourceCity, lat, lng } = geoService.getSource();
    console.log(`\n🚀 AdGuard Atlas`);
    console.log(`📡 Server running on http://localhost:${config.port}`);
    console.log(`🔄 Polling interval: ${config.pollInterval}ms`);
    console.log(`📊 Stats interval: ${config.statsInterval}ms`);
    console.log(`🌍 Source location: ${sourceCity} (${lat}, ${lng})`);
    console.log(`🔒 Environment: ${config.nodeEnv} | login user: ${dashboardUser}`);
    console.log(`\nWaiting for client connections...\n`);
  });
}
