import dns from 'dns/promises';
import { filteringReason, legacyIdentityFiltered, upstreamTimingProvenance } from './query-normalization.js';

// Proportion of total query time attributed to upstream DNS (non-cached queries with upstream server)
const UPSTREAM_TIME_RATIO = 0.85;
// Proportion of total query time attributed to upstream DNS (local responses with no upstream listed)
const LOCAL_RESPONSE_UPSTREAM_RATIO = 0.5;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_MIN_DELAY_MS = 5_000;
const CIRCUIT_MAX_DELAY_MS = 120_000;
const RETRY_AFTER_MAX_MS = 300_000;

function freshCircuit() {
  return { failures: 0, cooldowns: 0, retryAt: null, inFlight: false, lastFailure: null };
}

function retryAfterMs(header) {
  if (!header) return null;
  const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isNaN(wait) ? null : Math.max(0, Math.min(RETRY_AFTER_MAX_MS, wait));
}

function validateQueryLog(data) {
  if (!Array.isArray(data?.data) || data.data.some(entry => !entry || typeof entry !== 'object') ||
      (data.oldest != null && typeof data.oldest !== 'string')) {
    throw new Error('Invalid AdGuard query log response');
  }
  return data;
}

/**
 * AdGuard Home API Client
 * Handles authentication and fetching DNS query logs with proper error handling
 */
class AdGuardClient {
  constructor(url, username, password, options = {}) {
    this.baseUrl = url.replace(/\/$/, ''); // Remove trailing slash
    this.authHeader = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
    this.timeout = options.timeout || 10000; // 10 second default timeout
    this.maxRetries = options.maxRetries ?? 3;
    this.clock = options.clock ?? (() => performance.now());
    // Metrics or status success must not hide an outage of /control/querylog.
    this.circuits = { queryLog: freshCircuit(), stats: freshCircuit(), status: freshCircuit() };
    this.retryDelay = options.retryDelay || 1000;
    this.queryLogObserver = typeof options.queryLogObserver === 'function' ? options.queryLogObserver : null;
    this.queryLogObserverErrors = 0;
    this.maxResponseBytes = options.maxResponseBytes ?? 4 * 1024 ** 2;
    if (!Number.isInteger(this.maxResponseBytes) || this.maxResponseBytes < 1024 || this.maxResponseBytes > 16 * 1024 ** 2) {
      throw new Error('Invalid AdGuard response byte budget');
    }
  }

  /**
   * Fetch DNS query logs from AdGuard Home
   * @returns {Promise<Array>} Array of DNS query log entries
   */
  async getQueryLogPage({ olderThan = null, limit = 500 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('Invalid page limit');
    const url = new URL(this.baseUrl + '/control/querylog');
    url.searchParams.set('limit', String(limit));
    if (olderThan) url.searchParams.set('older_than', olderThan);
    const data = await this._fetchWithRetry(url.toString(), {}, 'queryLog', validateQueryLog);
    const entries=this.parseQueryLogs(data.data, Infinity);
    if(this.queryLogObserver){try{const result=this.queryLogObserver(data.data);if(result&&typeof result.catch==='function')result.catch(()=>this.queryLogObserverErrors++);}catch{this.queryLogObserverErrors++;}}
    return { entries, oldest: data.oldest || null };
  }

  async getQueryLog() {
    const data = await this._fetchWithRetry(`${this.baseUrl}/control/querylog`, {}, 'queryLog', validateQueryLog);
    return this.parseQueryLogs(data.data);
  }

  /**
   * Fetch statistics from AdGuard Home
   * @returns {Promise<Object>} Statistics object
   */
  async getStats() {
    const data = await this._fetchWithRetry(`${this.baseUrl}/control/stats`, {}, 'stats', data => {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid AdGuard stats response');
      return data;
    });
    return {
      numDnsQueries: data.num_dns_queries || 0,
      numBlockedFiltering: data.num_blocked_filtering || 0,
      avgProcessingTime: data.avg_processing_time || 0,
      topQueriedDomains: data.top_queried_domains || [],
      topBlockedDomains: data.top_blocked_domains || [],
      topClients: data.top_clients || []
    };
  }

  /**
   * Test connection to AdGuard Home, without an extra background probe.
   * @returns {Promise<boolean>}
   */
  async testConnection() {
    try {
      return await this._runRequest('status', async () => {
        const response = await this._fetch(`${this.baseUrl}/control/status`);
        response.body?.cancel().catch(() => {});
        return response.ok;
      }, 0);
    } catch { return false; }
  }

  circuitStatus() {
    const now = this.clock();
    return Object.fromEntries(Object.entries(this.circuits).map(([lane, circuit]) => [lane, {
      state: circuit.retryAt === null ? 'closed' : now < circuit.retryAt ? 'open' : 'half-open',
      retryAfterMs: circuit.retryAt === null ? null : Math.max(0, Math.ceil(circuit.retryAt - now)),
      inFlight: circuit.inFlight,
      consecutiveFailures: circuit.failures,
      lastFailure: circuit.lastFailure
    }]));
  }

  /**
   * Parse and sanitize DNS query logs
   * @param {Array} logs - Raw log entries from AdGuard
   * @returns {Array} Parsed and sanitized log entries
   */
  parseQueryLogs(logs, answerLimit = 3) {
    if (!Array.isArray(logs)) {
      console.warn('Expected array of logs, received:', typeof logs);
      return [];
    }

    return logs.map(log => {
      const classification = filteringReason(log.reason);
      const filtered = classification.category === 'blocked';

      // Calculate upstream elapsed time
      // AdGuard doesn't provide separate upstream time, so we estimate:
      // - For cached queries: upstream time is 0 (served from cache)
      // - For non-cached queries: upstream is ~85% of total (AdGuard processing is ~15%)
      let upstreamElapsed = null;
      const totalElapsed = log.elapsedMs ? parseFloat(log.elapsedMs) : 0;
      
      if (log.cached) {
        upstreamElapsed = 0; // Cached responses don't hit upstream
      } else if (totalElapsed > 0 && log.upstream) {
        // Query went to upstream DNS server - estimate upstream time
        upstreamElapsed = parseFloat((totalElapsed * UPSTREAM_TIME_RATIO).toFixed(2));
      } else if (totalElapsed > 0) {
        // No upstream server listed but query processed (possibly local response)
        upstreamElapsed = parseFloat((totalElapsed * LOCAL_RESPONSE_UPSTREAM_RATIO).toFixed(2));
      }

      const parsedAnswer = this.parseAnswer(log.answer, answerLimit);

      return {
        timestamp: new Date(log.time),
        timestampRaw: log.time,
        client: this.sanitizeIP(log.client),
        domain: this.sanitizeDomain(log.question?.name || 'unknown'),
        type: log.question?.type || 'A',
        status: log.status || 'NOERROR',
        elapsed: totalElapsed.toFixed(2),
        answer: parsedAnswer.ips, // Extract IPs array
        cname: parsedAnswer.cname, // Store CNAME for later resolution
        upstream: log.upstream || '',
        upstreamElapsed,
        upstreamTiming: upstreamTimingProvenance({ upstreamElapsed, cached: log.cached, upstream: log.upstream }),
        cached: log.cached || false,
        filtered,
        identityFiltered: legacyIdentityFiltered(log),
        filteringCategory: classification.category,
        filteringKnown: classification.known,
        reason: log.reason || ''
      };
    });
  }

  /**
   * Parse DNS answer to extract IP addresses
   * Follows CNAME chains when possible
   * @param {Array} answer - DNS answer array
   * @returns {Object} Object with IPs array and optional CNAME to resolve
   */
  parseAnswer(answer, answerLimit = 3) {
    if (!answer || !Array.isArray(answer)) return { ips: [], cname: null };

    const ips = [];
    let cnameTarget = null;

    // First pass: collect all A/AAAA records directly
    for (const record of answer) {
      if ((record.type === 'A' || record.type === 'AAAA') && record.value) {
        if (this.isValidIP(record.value)) {
          ips.push(record.value);
        }
      } else if (record.type === 'CNAME' && record.value && !cnameTarget) {
        // Store the first CNAME target for potential resolution
        cnameTarget = record.value;
      }
    }

    // If we found IPs, return them (most common case)
    if (ips.length > 0) {
      return { ips: ips.slice(0, answerLimit), cname: null };
    }

    // Second pass: if no IPs found, check if there are CNAMEs with nested answers
    const allRecords = answer.flatMap(a => {
      // Check if this is a CNAME with nested answer
      if (a.type === 'CNAME' && Array.isArray(a.answer)) {
        return a.answer;
      }
      return [a];
    });

    // Try again with flattened records
    for (const record of allRecords) {
      if ((record.type === 'A' || record.type === 'AAAA') && record.value) {
        if (this.isValidIP(record.value)) {
          ips.push(record.value);
        }
      }
    }

    if (ips.length > 0) {
      return { ips: ips.slice(0, answerLimit), cname: null };
    }

    // No IPs found, return CNAME for potential resolution
    return { ips: [], cname: cnameTarget };
  }

  /**
   * Resolve CNAME to IP addresses using system DNS
   * @param {string} hostname - Hostname to resolve
   * @returns {Promise<Array>} Array of IP addresses
   */
  async resolveCNAME(hostname) {
    if (!hostname || typeof hostname !== 'string') return [];

    try {
      // Try IPv4 first
      const addresses = await dns.resolve4(hostname);
      return addresses.slice(0, 3); // Limit to 3 IPs
    } catch (err) {
      // If IPv4 fails, try IPv6
      try {
        const addresses = await dns.resolve6(hostname);
        return addresses.slice(0, 3);
      } catch (err2) {
        // Both failed
        console.log(`📋 CNAME resolution failed for ${hostname}: ${err.code || err.message}`);
        return [];
      }
    }
  }

  /**
   * Validate IP address format
   * @param {string} ip - IP address to validate
   * @returns {boolean}
   */
  isValidIP(ip) {
    if (!ip || typeof ip !== 'string') return false;
    
    // Exclude special addresses
    if (ip === '::' || ip === '0.0.0.0' || ip === '127.0.0.1' || ip === '::1') {
      return false;
    }

    // IPv4 validation
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (ipv4Regex.test(ip)) {
      const parts = ip.split('.').map(Number);
      return parts.every(part => part >= 0 && part <= 255);
    }

    // IPv6 validation (simplified)
    const ipv6Regex = /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
    return ipv6Regex.test(ip);
  }

  /**
   * Sanitize IP address (remove port, validate format)
   * @param {string} ip - IP address
   * @returns {string} Sanitized IP
   */
  sanitizeIP(ip) {
    if (!ip || typeof ip !== 'string') return 'unknown';

    // Bracketed IPv6 with optional port: [::1]:53 → ::1
    const bracketedMatch = ip.match(/^\[([^\]]+)\](?::\d+)?$/);
    if (bracketedMatch) return bracketedMatch[1];

    // Plain IPv4 with port: 1.2.3.4:5353 → 1.2.3.4
    // Only strip when there is exactly one colon (multiple colons = bare IPv6, no port)
    const colonCount = (ip.match(/:/g) || []).length;
    if (colonCount === 1) {
      const [host, port] = ip.split(':');
      if (/^\d+$/.test(port)) return host;
    }

    return ip;
  }

  /**
   * Sanitize domain name
   * @param {string} domain - Domain name
   * @returns {string} Sanitized domain
   */
  sanitizeDomain(domain) {
    if (!domain || typeof domain !== 'string') return 'unknown';
    
    // Remove trailing dot, convert to lowercase, and trim
    return domain.replace(/\.$/, '').toLowerCase().trim();
  }

  /**
   * Fetch with timeout and abort controller
   * @private
   */
  async _fetch(url, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          'Authorization': this.authHeader,
          ...options.headers
        },
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        const status = response.status;
        const auth = status === 401 || status === 403;
        const throttled = status === 429;
        const transient = status === 408 || status === 425 || throttled || status >= 500;
        const retryAfter = transient ? retryAfterMs(response.headers.get('retry-after')) : null;
        throw Object.assign(new Error(`AdGuard API error: HTTP ${status}`), {
          status, retryable: transient,
          openCircuit: auth || throttled || retryAfter !== null,
          retryAfterMs: retryAfter,
          upstreamReason: auth ? 'auth' : throttled ? 'rate-limit' : `http-${status}`
        });
      }

      return response;
    } catch (error) {
      clearTimeout(timeoutId);
      
      if (error.name === 'AbortError') {
        throw Object.assign(new Error(`Request timeout after ${this.timeout}ms`), { upstreamReason: 'timeout' });
      }
      
      throw error;
    }
  }

  async _fetchWithRetry(url, options = {}, lane = 'queryLog', validate = data => data) {
    return this._runRequest(lane, async () => validate(await this._readJSON(await this._fetch(url, options))));
  }

  async _runRequest(lane, attempt, maxRetries = this.maxRetries) {
    const circuit = this.circuits[lane];
    const now = this.clock();
    const halfOpen = circuit.retryAt !== null;
    if (halfOpen && (now < circuit.retryAt || circuit.inFlight)) {
      throw Object.assign(new Error(`AdGuard ${lane} temporarily paused`), {
        code: 'ATLAS_UPSTREAM_CIRCUIT_OPEN',
        retryAfterMs: Math.max(0, Math.ceil(circuit.retryAt - now))
      });
    }
    // Normal poll loops need at most one call per lane; do not stack requests
    // while slow responses (or retries) are still in flight.
    if (circuit.inFlight) throw Object.assign(new Error(`AdGuard ${lane} request already in progress`), {
      code: 'ATLAS_UPSTREAM_BUSY'
    });

    circuit.inFlight = true;
    try {
      for (let retry = 0; ; retry++) {
        try {
          const result = await attempt();
          Object.assign(circuit, freshCircuit());
          return result;
        } catch (error) {
          circuit.failures++;
          circuit.lastFailure = error.upstreamReason ?? 'transport-or-response';
          if (halfOpen || error.openCircuit || circuit.failures >= CIRCUIT_FAILURE_THRESHOLD) {
            const delay = Math.min(CIRCUIT_MAX_DELAY_MS, CIRCUIT_MIN_DELAY_MS * 2 ** circuit.cooldowns);
            circuit.cooldowns++;
            circuit.retryAt = this.clock() + Math.max(delay, error.retryAfterMs ?? 0);
            throw error;
          }
          if (error.retryable === false || retry >= maxRetries) throw error;
          await this._delay(this.retryDelay * 2 ** retry * (0.75 + Math.random() * 0.5));
        }
      }
    } finally { circuit.inFlight = false; }
  }

  async _readJSON(response) {
    if (!response.body?.getReader) return response.json();
    const reader = response.body.getReader();
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reader.cancel().catch(() => {});
    }, this.timeout);
    try {
      const chunks = [];
      let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (expired) throw Object.assign(new Error('AdGuard response body timeout'), { upstreamReason: 'timeout' });
        if (done) break;
        bytes += value.byteLength;
        if (bytes > this.maxResponseBytes) {
          await reader.cancel();
          const error = new Error('AdGuard response exceeds byte budget');
          error.retryable = false;
          error.upstreamReason = 'response-budget';
          throw error;
        }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
  }

  /**
   * Delay helper for retries
   * @private
   */
  _delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

export default AdGuardClient;
