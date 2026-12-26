import {observedClientIdentity, normalizeClientInstance} from './client-identity.js';

export const CLIENT_SOURCE_LIMITS = Object.freeze({entries: 256, bytes: 65536, settingsBytes: 262144});
export const CLIENT_SOURCE_KINDS = Object.freeze(['firewall', 'aggregator', 'shared']);
const fail = code => { throw Object.assign(Error(code), {code}); };
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const exact = (v, keys) => {
  if (!plain(v) || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v, k))) fail('client-source-invalid-record');
};
const identity = (instance, client) => {
  try { return observedClientIdentity(instance, client); }
  catch { fail('client-source-invalid-client'); }
};
const key = e => JSON.stringify([e.instance, e.client]);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function compile(value) {
  exact(value, ['version', 'revision', 'entries']);
  if (value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !Array.isArray(value.entries) || value.entries.length > CLIENT_SOURCE_LIMITS.entries) fail('client-source-record-budget');
  const seen = new Set();
  const entries = value.entries.map(raw => {
    exact(raw, ['instance', 'client', 'kind']);
    const id = identity(raw.instance, raw.client);
    if (!CLIENT_SOURCE_KINDS.includes(raw.kind)) fail('client-source-invalid-kind');
    if (seen.has(id.key)) fail('client-source-duplicate-client');
    seen.add(id.key);
    return Object.freeze({instance: id.instance, client: id.address, kind: raw.kind});
  }).sort((a, b) => compare(a.instance, b.instance) || compare(a.client, b.client));
  const result = {version: 1, revision: value.revision, entries: Object.freeze(entries)};
  if (Buffer.byteLength(JSON.stringify(result)) > CLIENT_SOURCE_LIMITS.bytes) fail('client-source-byte-budget');
  return Object.freeze(result);
}

// Current manual context only; no detection, network or history writes.
// Exact observed addresses only. A declaration never identifies devices behind this source.
export class ClientSourceAwareness {
  constructor(store, instance, {canWrite = () => true} = {}) {
    normalizeClientInstance(instance);
    Object.assign(this, {store, instance, canWrite});
    this.reload();
  }
  reload() {
    const next = compile(this.store.data.clientSourceDeclarations === undefined
      ? {version: 1, revision: 0, entries: []} : this.store.data.clientSourceDeclarations);
    this.record = next;
    this.index = new Map(next.entries.map(e => [key(e), e]));
    return this.snapshot();
  }
  snapshot() {
    return Object.freeze({revision: this.record.revision, instance: this.instance,
      entries: Object.freeze(this.record.entries.filter(e => e.instance === this.instance)),
      limits: CLIENT_SOURCE_LIMITS, kinds: CLIENT_SOURCE_KINDS,
      identityScope: 'observed-address-per-instance', deviceIdentityKnown: false});
  }
  set(client, kind, revision) {
    if (!Number.isSafeInteger(revision) || revision !== this.record.revision
        || revision !== (this.store.data.clientSourceDeclarations?.revision ?? 0)) fail('client-source-revision-conflict');
    if (revision === Number.MAX_SAFE_INTEGER) fail('client-source-revision-budget');
    const id = identity(this.instance, client);
    if (kind !== null && !CLIENT_SOURCE_KINDS.includes(kind)) fail('client-source-invalid-kind');
    const entries = this.record.entries.filter(e => key(e) !== id.key);
    if (kind !== null) entries.push({instance: id.instance, client: id.address, kind});
    const next = compile({version: 1, revision: revision + 1, entries});
    if (Buffer.byteLength(JSON.stringify({...this.store.data, clientSourceDeclarations: next})) > CLIENT_SOURCE_LIMITS.settingsBytes)
      fail('client-source-settings-budget');
    if (this.canWrite() !== true) fail('client-source-storage-deferred');
    this.store.update({clientSourceDeclarations: next}); // Commit before publishing; never evict a manual declaration.
    this.record = next;
    this.index = new Map(next.entries.map(e => [key(e), e]));
    return this.snapshot();
  }
  resolve(client) {
    const id = identity(this.instance, client), entry = this.index.get(id.key);
    return Object.freeze({instance: id.instance, client: id.address,
      sharedSourceState: entry ? 'configured-shared' : 'unknown',
      kind: entry?.kind ?? null, source: entry ? 'manual-declaration' : 'unavailable',
      identityScope: 'observed-address-per-instance', deviceIdentityKnown: false,
      hiddenDevicesKnown: false, revision: this.record.revision});
  }
}
