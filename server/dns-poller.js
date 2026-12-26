import { captureSegmentAssignment } from './network-segment-live.js';
import { randomUUID } from 'node:crypto';

const MAX_WS_BUFFER_BYTES = 1024 * 1024;
const CIRCUIT_OPEN = 'ATLAS_UPSTREAM_CIRCUIT_OPEN';
const UPSTREAM_BUSY = 'ATLAS_UPSTREAM_BUSY';
const SAFE_UPSTREAM_REASONS = new Set(['auth', 'rate-limit', 'timeout', 'response-budget', 'transport-or-response']);
const SAFE_POLL_MESSAGES = new Set([
  'Invalid AdGuard query log response', 'Invalid AdGuard stats response',
  'Invalid AdGuard query log page', 'AdGuard query log cursor did not advance',
  'AdGuard page exceeds collector byte budget', 'Analytics storage budget reached; collection deferred'
]);

function pollDeferred(error) {
  return error?.code === CIRCUIT_OPEN || error?.code === UPSTREAM_BUSY;
}

function pollFailureDetail(error) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) return `AdGuard HTTP ${error.status}`;
  if (error?.upstreamReason === 'timeout') return 'AdGuard request timed out';
  if (error?.upstreamReason === 'response-budget') return 'AdGuard response exceeded byte budget';
  if (error?.name === 'SyntaxError') return 'AdGuard returned invalid JSON';
  if (error?.name === 'TypeError') return 'AdGuard transport or response failure';
  if (error?.code === 'ATLAS_STORAGE_PRESSURE') return 'Analytics storage pressure';
  if (SAFE_POLL_MESSAGES.has(error?.message)) return error.message;
  return 'Unexpected polling failure';
}

function safeCircuit(circuit) {
  if (!circuit) return null;
  const { state, retryAfterMs, inFlight, consecutiveFailures, lastFailure } = circuit;
  return {
    state, retryAfterMs, inFlight, consecutiveFailures,
    lastFailure: SAFE_UPSTREAM_REASONS.has(lastFailure) || /^http-[45]\d{2}$/.test(lastFailure) ? lastFailure : null
  };
}

export class DNSPoller {
  constructor(adguardClient, geoService, config, homepage = null, collector = null, analyticsStore = null) {
    this.adguardClient = adguardClient;
    this.geoService = geoService;
    this.config = config;
    this.homepage = homepage;
    this.collector = collector;
    this.analyticsStore = analyticsStore;
    this.enrichmentInFlight = false;
    this.stopped = false;
    this.streamId = randomUUID();
    this.nextQueryId = 0;
    this.streamStartedAt = null;

    this.activeConnections = new Map();
    this.dnsPollInFlight = false;
    this.lastPollSuccess = null;
    this.lastPollFailure = null;
    this.lastStatsSuccess = null;
    this.lastStatsFailure = null;
    this.pollTracking = {
      queryLog: { outcome: null, circuitDeferrals: 0, busyDeferrals: 0 },
      stats: { outcome: null, circuitDeferrals: 0, busyDeferrals: 0 }
    };
    this.skippedLiveMessages = 0;
    this.processedIds = new Set();
    this.lastPollTime = Date.now();
    this.dnsPollingInterval = null;
    this.statsPollingInterval = null;
  }

  addConnection(ws) {
    this.activeConnections.set(ws, Date.now());
  }

  removeConnection(ws) {
    this.activeConnections.delete(ws);
  }

  startPolling() {
    this.stopped = false;
    if (this.activeConnections.size && !this.statsPollingInterval) {
      const pollStats = () => this.pollStats().catch(error => this.reportPollFailure('stats', error));
      this.statsPollingInterval = setInterval(pollStats, this.config.statsInterval);
      pollStats();
    }
    if (this.dnsPollingInterval || (!this.collector && !this.homepage && !this.activeConnections.size)) return;

    this.streamStartedAt = this.lastPollTime = Date.now();
    this.debug('▶️  Starting DNS polling...');

    this.dnsPollingInterval = setInterval(
      () => this.pollDNSLogs().catch(error => this.reportPollFailure('queryLog', error, true)),
      this.config.pollInterval
    );

    this.pollDNSLogs().catch(error => this.reportPollFailure('queryLog', error));
  }

  stopPolling() {
    if (this.activeConnections.size) return;
    clearInterval(this.statsPollingInterval);
    this.statsPollingInterval = null;
    if (!this.collector && !this.homepage) this.stopDNSPolling();
  }

  stopDNSPolling() {
    clearInterval(this.dnsPollingInterval);
    this.dnsPollingInterval = null;
  }

  async pollDNSLogs() {
    if (this.dnsPollInFlight) {
      this.pollTracking.queryLog.busyDeferrals++;
      return;
    }
    this.dnsPollInFlight = true;
    const currentPollTime = Date.now();
    const cutoffTime = this.lastPollTime - 2000;
    try {
      if (this.collector) {
        const result = await this.collector.poll(currentPollTime);
        if (result?.busy) {
          this.pollTracking.queryLog.busyDeferrals++;
          return;
        }
      } else {
        await this.processQueryLog(currentPollTime, cutoffTime);
      }
      this.lastPollSuccess = new Date().toISOString();
      this.pollTracking.queryLog.outcome = 'success';
    } catch (error) {
      this.recordPollFailure('queryLog', error);
      throw error;
    } finally {
      this.dnsPollInFlight = false;
      if (this.collector) {
        // Drain existing work even when a full pending budget rejects a new page.
        this.startEnrichment();
      }
    }
  }

  recordPollFailure(lane, error) {
    const tracking = this.pollTracking[lane];
    if (error?.code === CIRCUIT_OPEN) tracking.circuitDeferrals++;
    else if (error?.code === UPSTREAM_BUSY) tracking.busyDeferrals++;
    else {
      tracking.outcome = 'failure';
      if (lane === 'queryLog') this.lastPollFailure = new Date().toISOString();
      else this.lastStatsFailure = new Date().toISOString();
    }
  }

  reportPollFailure(lane, error, notify = false) {
    // The failed request/probe is reported; scheduled skips are visible only
    // as counters and must not overwrite the actual failure timestamp.
    if (pollDeferred(error)) return;
    console.error(lane === 'queryLog' ? 'Error in DNS polling:' : 'Error in stats polling:', pollFailureDetail(error));
    if (notify) this.broadcast({ type: 'error', message: 'Failed to fetch DNS logs' });
  }

  upstreamSnapshot() {
    const source = this.adguardClient.circuitStatus?.();
    const circuits = {
      queryLog: safeCircuit(source?.queryLog),
      stats: safeCircuit(source?.stats),
      status: safeCircuit(source?.status)
    };
    const polling = {
      queryLog: { active: this.dnsPollingInterval !== null, intervalMs: this.config.pollInterval,
        lastSuccess: this.lastPollSuccess, lastFailure: this.lastPollFailure, ...this.pollTracking.queryLog },
      stats: { active: this.statsPollingInterval !== null, intervalMs: this.config.statsInterval,
        lastSuccess: this.lastStatsSuccess, lastFailure: this.lastStatsFailure, ...this.pollTracking.stats }
    };
    const active = Object.keys(polling).filter(lane => polling[lane].active);
    const degraded = active.some(lane => polling[lane].outcome === 'failure' ||
      (circuits[lane] && circuits[lane].state !== 'closed'));
    return {
      state: active.length === 0 ? 'idle' : degraded ? 'degraded'
        : active.every(lane => polling[lane].outcome === 'success') ? 'ready' : 'starting',
      circuits, polling,
      budget: { maxResponseBytes: this.adguardClient.maxResponseBytes ?? null,
        collection: this.collector ? {
          pageSize: this.collector.pageSize, pagesPerPoll: this.collector.pagesPerPoll,
          maxBufferedEvents: this.collector.maxBufferedEvents, maxBufferedBytes: this.collector.maxBufferedBytes,
          flushMs: this.collector.flushMs, backfillMs: this.collector.backfillMs, liveWindowMs: this.collector.liveWindowMs
        } : null }
    };
  }

  startEnrichment() {
    if (this.enrichmentInFlight || this.stopped) return;
    this.enrichmentTask = this.drainEnrichment().catch(error => {
      this.lastEnrichmentFailure = new Date().toISOString();
      console.error('Enrichment batch failed:', error.message);
    });
  }

  async drainEnrichment() {
    if (this.enrichmentInFlight || this.stopped) return;
    this.enrichmentInFlight = true;
    try {
      this.analyticsStore.storageHealth?.assertWritable();
      const started = Date.now();
      const prepared = [];
      for (const { id, entry } of this.analyticsStore.pending(250)) {
        if (this.stopped) break;
        prepared.push({ id, acquisitionMode:this.analyticsStore.acquisitionModes?.get(id)??'unknown', ...await this.prepareDNSEntry(entry) });
        if (Date.now() - started >= 25) break;
      }
      if (!prepared.length) return;
      const completed = new Set(this.analyticsStore.completeBatch(prepared));
      for (const result of prepared) {
        if (completed.has(result.id)) this.publishPrepared(result);
      }
      this.lastEnrichmentSuccess = new Date().toISOString();
    } finally {
      this.enrichmentInFlight = false;
    }
  }

  async processQueryLog(currentPollTime, cutoffTime) {
    const logs = await this.adguardClient.getQueryLog();
    if (!this.homepage && !this.activeConnections.size) return;
    const timeSinceLastPoll = currentPollTime - this.lastPollTime;

    const blockedCount = logs.filter(entry => entry.filtered).length;
    const totalCount = logs.length;

    const streamStart = this.homepage
      ? this.streamStartedAt ?? this.lastPollTime
      : Math.min(...this.activeConnections.values());
    const newEntries = logs
      .filter(entry => entry.timestamp > cutoffTime && entry.timestamp >= streamStart)
      .sort((a, b) => a.timestamp - b.timestamp);

    if (totalCount > 0) {
      this.debug(`📊 Fetched ${totalCount} DNS entries (${blockedCount} blocked) - ${newEntries.length} new entries since last poll (${(timeSinceLastPoll / 1000).toFixed(1)}s ago)`);
    }

    this.lastPollTime = Math.max(this.lastPollTime, currentPollTime);
    let processedCount = 0;
    let skippedDuplicates = 0;

    for (const entry of newEntries) {
      const entryId = `${entry.timestamp.getTime()}-${entry.domain}-${entry.client}-${entry.type}`;

      if (this.processedIds.has(entryId)) {
        skippedDuplicates++;
        continue;
      }

      this.processedIds.add(entryId);
      if (this.processedIds.size > this.config.maxProcessedIds) {
        const firstId = this.processedIds.values().next().value;
        this.processedIds.delete(firstId);
      }

      await this.processDNSEntry(entry);
      processedCount++;
    }

    if (processedCount > 0 || skippedDuplicates > 0) {
      this.debug(`✅ Processed ${processedCount} new queries (skipped ${skippedDuplicates} duplicates)`);
    }
  }

  async pollStats() {
    try {
      const stats = await this.adguardClient.getStats();
      this.lastStatsSuccess = new Date().toISOString();
      this.pollTracking.stats.outcome = 'success';
      this.broadcast({ type: 'stats', data: stats });
    } catch (error) {
      this.recordPollFailure('stats', error);
      throw error;
    }
  }

  async _resolveToIPs(target, label) {
    try {
      const ips = await this.adguardClient.resolveCNAME(target);
      if (ips && ips.length > 0) {
        this.debug(`✅ ${label} resolved to ${ips.join(', ')}`);
        return ips;
      }
      this.debug(`⚠️  ${label} resolution failed`);
    } catch (error) {
      console.error(`❌ ${label} resolution error:`, error.message);
    }
    return null;
  }

  publishPrepared({ id, entry, lookups, inferred, messages, acquisitionMode, segmentAssignment }) {
    if (!this.analyticsStore && !entry.filtered && !inferred) this.homepage?.record(entry.timestamp, lookups);
    const queryId = id === undefined ? `${this.streamId}:${this.nextQueryId++}`
      : `${this.collector?.instance || 'default'}:${id}:${entry.timestampRaw}`;
    for (const [index,message] of messages.entries()) {
      const queryBatch = this.config.liveFiltersEnabled ? {index,size:messages.length,instance:this.collector?.instance || 'default',acquisitionMode:['live','backfill'].includes(acquisitionMode)?acquisitionMode:'unknown'} : undefined;
      this.broadcast({ ...message, queryId, ...(queryBatch ? {queryBatch} : {}), ...(this.config.liveFiltersEnabled&&segmentAssignment ? {segmentAssignment} : {}) });
    }
  }

  async processDNSEntry(rawEntry, commitEnrichment = null) {
    const prepared = await this.prepareDNSEntry(rawEntry);
    if (commitEnrichment && !commitEnrichment(prepared.lookups, prepared.inferred)) return;
    this.publishPrepared(prepared);
  }

  async prepareDNSEntry(rawEntry) {
    const entry = { ...rawEntry };
    let segmentAssignment;
    if(this.config.liveFiltersEnabled||this.analyticsStore?.segmentHistory||this.analyticsStore?.clientHistory||this.analyticsStore?.securityCore||this.analyticsStore?.securityFirstSeen?.scopes?.includes('segment')){
      try{segmentAssignment=captureSegmentAssignment(this.config.segmentSettings,entry.client);}
      catch{console.error('Segment assignment unavailable');}
    }
    const source = this.geoService.getSource();
    const messages = [];

    this.debug(`\n🔍 Processing DNS Entry: ${entry.domain} (${entry.type}) - IP: ${entry.answer?.join(', ') || 'none'}`);

    if (!entry.answer || entry.answer.length === 0) {
      if (this.config.inferDnsAnswers && entry.cname && !entry.filtered) {
        const ips = await this._resolveToIPs(entry.cname, `CNAME ${entry.cname}`);
        if (ips) { entry.answer = ips; entry.resolvedFromCname = true; }
      }

      if (!entry.answer || entry.answer.length === 0) {
        const nonIpRecordTypes = ['HTTPS', 'SRV', 'MX', 'TXT', 'NS', 'SOA', 'CAA', 'DNSKEY', 'DS'];
        if (this.config.inferDnsAnswers && nonIpRecordTypes.includes(entry.type) && !entry.filtered) {
          const ips = await this._resolveToIPs(entry.domain, `${entry.type}→A/AAAA ${entry.domain}`);
          if (ips) { entry.answer = ips; entry.resolvedFromNonIpRecord = true; }
        }
      }

      if (!entry.answer || entry.answer.length === 0) {
        if (Math.random() < (entry.filtered ? 0.1 : 0.05)) {
          const statusMsg = entry.filtered
            ? `blocked (reason: ${entry.reason})`
            : (entry.status === 'NXDOMAIN' ? 'domain not found' : 'no IP addresses');
          this.debug(`${entry.filtered ? '🚫' : 'ℹ️ '} ${entry.domain}: ${statusMsg}`);
        }
        messages.push({
          type: 'dns_query',
          timestamp: entry.timestamp.toISOString(),
          source,
          destination: null,
          data: {
            domain: entry.domain,
            ip: entry.filtered ? 'Blocked' : 'No Answer',
            queryType: entry.type,
            elapsed: entry.elapsed,
            upstream: entry.upstreamElapsed,
            upstreamTiming: entry.upstreamTiming,
            cached: entry.cached,
            filtered: entry.filtered,
            filteringCategory: entry.filteringCategory,
            filteringKnown: entry.filteringKnown,
            clientIp: entry.client,
            status: entry.status
          }
        });
        return { entry, messages, lookups: [], inferred: false, segmentAssignment };
      }
    }

    const lookups = new Array(entry.answer.length);
    let nextAnswer = 0;
    const worker = async () => {
      while (nextAnswer < entry.answer.length) {
        const index = nextAnswer++;
        const ip = entry.answer[index];
        lookups[index] = { ip, destination: await this.geoService.lookup(ip) };
      }
    };
    const results = await Promise.allSettled(Array.from({
      length: Math.min(this.config.geoConcurrency || 2, entry.answer.length)
    }, worker));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;

    const inferred = Boolean(entry.resolvedFromCname || entry.resolvedFromNonIpRecord);

    for (const { ip, destination } of lookups) {
      this.debug(`  🌍 Looking up GeoIP for: ${ip}`);

      if (destination) {
        this.debug(`  ✅ GeoIP found: ${destination.city}, ${destination.country} (${destination.lat}, ${destination.lng})`);
      } else {
        this.debug(`  ❌ GeoIP lookup failed for: ${ip} (private IP or API failure)`);
      }

      let queryTypeLabel = entry.type;
      if (entry.resolvedFromCname && entry.cname) {
        queryTypeLabel = `CNAME→A/AAAA`;
      } else if (entry.resolvedFromNonIpRecord) {
        queryTypeLabel = `${entry.type}→A/AAAA`;
      }

      const message = {
        type: 'dns_query',
        timestamp: entry.timestamp.toISOString(),
        source,
        destination,
        data: {
          domain: entry.domain,
          ip,
          provenance: inferred ? 'inferred' : 'observed',
          queryType: queryTypeLabel,
          cname: entry.resolvedFromCname ? entry.cname : undefined,
          elapsed: entry.elapsed,
          upstream: entry.upstreamElapsed,
          upstreamTiming: entry.upstreamTiming,
          cached: entry.cached,
          filtered: entry.filtered,
          filteringCategory: entry.filteringCategory,
          filteringKnown: entry.filteringKnown,
          clientIp: entry.client,
          status: entry.status
        }
      };

      this.debug(`  📤 Broadcasting: destination=${destination ? 'YES' : 'NO'}`);
      messages.push(message);
    }
    return { entry, lookups, inferred, messages, segmentAssignment };
  }

  broadcast(message) {
    const data = JSON.stringify(message);

    const liveQuery = message.type === 'dns_query';
    const queryTime = liveQuery ? Date.parse(message.timestamp) : Infinity;
    for (const [ws, connectedAt] of this.activeConnections) {
      if (ws.readyState === 1 && queryTime >= connectedAt) {
        if (liveQuery && ws.bufferedAmount + Buffer.byteLength(data) > MAX_WS_BUFFER_BYTES) {
          this.skippedLiveMessages++;
          continue;
        }
        try {
          ws.send(data);
        } catch (error) {
          console.error('Error broadcasting to client:', error.message);
        }
      }
    }
  }

  debug(...args) {
    if (this.config.debugDns) console.log(...args);
  }

  shutdown() {
    this.stopped = true;
    for (const ws of this.activeConnections.keys()) {
      ws.close(1000, 'Server shutting down');
    }
    this.activeConnections.clear();
    this.stopPolling();
    this.stopDNSPolling();
  }
}

