const GiB = 1024 ** 3;

export const RESOURCE_PROFILES = {
  eco: { rawDays: 7, rollupDays: 90, pollMs: 5000, flushMs: 5000, maxPending: 2000,
    cacheEntries: 10000, geoConcurrency: 1, maxArcs: 100, databaseBytes: GiB, minFreeBytes: 64 * 1024 ** 2 },
  balanced: { rawDays: 30, rollupDays: 180, pollMs: 3000, flushMs: 2000, maxPending: 10000,
    cacheEntries: 50000, geoConcurrency: 2, maxArcs: 300, databaseBytes: 5 * GiB, minFreeBytes: 64 * 1024 ** 2 },
  performance: { rawDays: 90, rollupDays: 365, pollMs: 1000, flushMs: 1000, maxPending: 50000,
    cacheEntries: 200000, geoConcurrency: 4, maxArcs: 1000, databaseBytes: 20 * GiB, minFreeBytes: 64 * 1024 ** 2 }
};

const ranges = {
  rawDays: [1, 365], rollupDays: [1, 730], pollMs: [1000, 60000], flushMs: [100, 5000],
  maxPending: [100, 50000], cacheEntries: [100, 200000], geoConcurrency: [1, 4],
  maxArcs: [10, 1000], databaseBytes: [256 * 1024 ** 2, 100 * GiB], minFreeBytes: [16 * 1024 ** 2, 10 * GiB]
};

export function resourceSelection(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid resource settings');
  for (const key of Object.keys(input)) {
    if (!['profile', 'mode', 'pruningEnabled', 'overrides'].includes(key)) throw new Error(`Unknown resource setting: ${key}`);
  }
  const { profile = 'balanced', mode = 'live-only', pruningEnabled = false, overrides = {} } = input;
  if (!Object.hasOwn(RESOURCE_PROFILES, profile) || !['live-only', 'continuous'].includes(mode) ||
      typeof pruningEnabled !== 'boolean' || !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('Invalid resource settings');
  }
  const normalized = {};
  for (const key of Object.keys(overrides).sort()) {
    if (!Object.hasOwn(ranges, key)) throw new Error(`Unknown override: ${key}`);
    const value = overrides[key];
    const [min, max] = ranges[key];
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
    normalized[key] = value;
  }
  const effective = { ...RESOURCE_PROFILES[profile], ...normalized };
  if (effective.rollupDays < effective.rawDays) throw new Error('Rollup retention must cover raw retention');
  return { profile, mode, pruningEnabled, overrides: normalized };
}

export function resourceValues(selection) {
  return { ...RESOURCE_PROFILES[selection.profile], ...selection.overrides };
}

export class ResourceSettings {
  constructor(store, auth, initial = {}) {
    this.store = store;
    this.auth = auth;
    this.initial = resourceSelection(initial);
    this.running = this.current();
  }

  current() {
    const record = this.store.data.resources;
    const selection = resourceSelection(record?.selection ?? this.initial);
    return { revision: record?.revision ?? 0, selection, effective: resourceValues(selection) };
  }

  preview(input) {
    const selection = resourceSelection(input);
    const current = this.current();
    const effective = resourceValues(selection);
    const requiresPruningConfirmation = (selection.pruningEnabled && !current.selection.pruningEnabled) ||
      effective.rawDays < current.effective.rawDays || effective.rollupDays < current.effective.rollupDays;
    const diff = Object.keys(effective).filter(key => effective[key] !== current.effective[key])
      .map(key => ({ key, previous: current.effective[key], next: effective[key] }));
    for (const key of ['profile', 'mode', 'pruningEnabled']) {
      if (selection[key] !== current.selection[key]) {
        diff.push({ key, previous: current.selection[key], next: selection[key] });
      }
    }
    return {
      effective, diff, requiresPruningConfirmation, restartRequired: true,
      ticket: this.auth.seal({ k: 'resource-change', revision: current.revision,
        selection, requiresPruningConfirmation }, 5 * 60 * 1000)
    };
  }

  apply(ticket, confirmPruning = false) {
    const proposal = this.auth.unseal(ticket);
    if (proposal?.k !== 'resource-change' || proposal.revision !== this.current().revision) {
      throw new Error('Resource preview expired or changed. Preview again.');
    }
    if (proposal.requiresPruningConfirmation && confirmPruning !== true) {
      throw new Error('Confirm retention pruning before applying');
    }
    const selection = resourceSelection(proposal.selection);
    this.store.update({ resources: { revision: proposal.revision + 1, selection } });
    return { ...this.current(), restartRequired: true };
  }

  snapshot() {
    return { ...this.current(), running: this.running, profiles: RESOURCE_PROFILES };
  }
}
