import { compileSegmentConfig, SEGMENT_LIMITS } from './network-segments.js';
const fail = code => { const error = new Error(code); error.code = code; throw error; };
// Uses the existing settings store's commit-before-mutation contract, never M0 SQL.
export class NetworkSegmentSettings {
  constructor(store) {
    this.store = store;
    const record = store.data.networkSegments;
    if (record !== undefined && (!record || Object.keys(record).some(k => !['revision', 'config'].includes(k))
      || !Number.isSafeInteger(record.revision) || record.revision < 0)) fail('invalid-saved-segments');
    this.revision = record?.revision ?? 0;
    this.model = compileSegmentConfig(record ? record.config : { version: 1, segments: [] });
  }
  snapshot() { return Object.freeze({ revision: this.revision, config: this.model.config,
    limits: SEGMENT_LIMITS, identityScope: 'observed-address-only' }); }
  classify(address) { return this.model.classify(address); }
  checkRevision(revision) {
    if (!Number.isSafeInteger(revision) || revision !== this.revision) fail('segment-revision-conflict');
    if (revision === Number.MAX_SAFE_INTEGER) fail('segment-revision-budget');
  }
  replace(config, revision) {
    this.checkRevision(revision);
    const next = compileSegmentConfig(config), nextRevision = revision + 1;
    this.store.update({ networkSegments: { revision: nextRevision, config: next.config } });
    this.model = next; this.revision = nextRevision;
    return this.snapshot();
  }
  create(segment, revision) {
    this.checkRevision(revision);
    return this.replace({ version: 1, segments: [...this.model.config.segments, segment] }, revision);
  }
  update(id, patch, revision) {
    this.checkRevision(revision);
    const index = this.model.config.segments.findIndex(s => s.id === id);
    if (index < 0) fail('segment-not-found');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))
      || Object.hasOwn(patch, 'id')) fail('invalid-segment-patch');
    const segments = [...this.model.config.segments]; segments[index] = { ...segments[index], ...patch };
    return this.replace({ version: 1, segments }, revision);
  }
  remove(id, revision) {
    this.checkRevision(revision);
    if (!this.model.config.segments.some(s => s.id === id)) fail('segment-not-found');
    return this.replace({ version: 1, segments: this.model.config.segments.filter(s => s.id !== id) }, revision);
  }
}
