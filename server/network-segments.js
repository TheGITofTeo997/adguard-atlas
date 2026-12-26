import { isIP } from 'node:net';

// Pure configuration and observed-address classification: no IO, resolver or discovery.
export const SEGMENT_LIMITS = Object.freeze({ segments: 64, cidrsPerSegment: 16, cidrs: 256, bytes: 32768 });
export const SEGMENT_ICONS = Object.freeze(['network', 'server', 'computer', 'console', 'iot', 'guest', 'shield']);
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value, allowed) {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('invalid-segment-config');
}
function text(value, max) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\p{Cc}\p{Cf}]/u.test(value)) fail('invalid-segment-text');
  return value.trim();
}
const mask = (bits, prefix) => prefix ? ((1n << BigInt(prefix)) - 1n) << BigInt(bits - prefix) : 0n;
function ipv6String(value) {
  const groups = Array.from({ length: 8 }, (_, i) => Number((value >> BigInt((7 - i) * 16)) & 65535n).toString(16));
  let best = -1, length = 1;
  for (let i = 0; i < 8;) {
    if (groups[i] !== '0') { i++; continue; }
    let end = i; while (end < 8 && groups[end] === '0') end++;
    if (end - i > length) { best = i; length = end - i; } i = end;
  }
  return best < 0 ? groups.join(':') : groups.slice(0, best).join(':') + '::' + groups.slice(best + length).join(':');
}
function addressString(value, family) {
  return family === 4 ? [24n, 16n, 8n, 0n].map(n => Number((value >> n) & 255n)).join('.') : ipv6String(value);
}
function addressParts(input) {
  if (typeof input !== 'string' || input.length > 45 || input.includes('%')) return null;
  const family = isIP(input); if (!family) return null;
  if (family === 4) return { family, bits: 32, value: input.split('.').reduce((n, octet) => (n << 8n) | BigInt(octet), 0n), mapped: false };
  let valueText = input.toLowerCase();
  if (valueText.includes('.')) {
    const last = valueText.lastIndexOf(':'), octets = valueText.slice(last + 1).split('.').map(Number);
    valueText = valueText.slice(0, last + 1) + ((octets[0] << 8) | octets[1]).toString(16) + ':' + ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = valueText.split('::'), left = halves[0] ? halves[0].split(':') : [], right = halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  const value = groups.reduce((n, group) => (n << 16n) | BigInt('0x' + group), 0n);
  if ((value >> 32n) === 65535n) return { family: 4, bits: 32, value: value & 0xffffffffn, mapped: true };
  return { family, bits: 128, value, mapped: false };
}
export function canonicalObservedAddress(input) {
  const parsed = addressParts(input);
  return parsed ? Object.freeze({ family: parsed.family, address: addressString(parsed.value, parsed.family) }) : null;
}
function cidrParts(input) {
  if (typeof input !== 'string' || input.length > 49) fail('invalid-segment-cidr');
  const [address, prefixText, extra] = input.split('/');
  if (extra !== undefined || !/^(0|[1-9][0-9]{0,2})$/.test(prefixText ?? '')) fail('invalid-segment-cidr');
  const parsed = addressParts(address); if (!parsed) fail('invalid-segment-cidr');
  let prefix = Number(prefixText);
  // Mapped IPv6 denotes the corresponding IPv4 source, never a second identity.
  if (parsed.mapped) { if (prefix < 96 || prefix > 128) fail('invalid-mapped-segment-prefix'); prefix -= 96; }
  if (prefix > parsed.bits) fail('invalid-segment-cidr');
  const networkMask = mask(parsed.bits, prefix), network = parsed.value & networkMask;
  return { family: parsed.family, prefix, network, mask: networkMask, cidr: addressString(network, parsed.family) + '/' + prefix };
}
export function canonicalSegmentCidr(input) { return cidrParts(input).cidr; }

export function compileSegmentConfig(input) {
  keys(input, ['version', 'segments']);
  if (input.version !== 1 || !Array.isArray(input.segments) || input.segments.length > SEGMENT_LIMITS.segments) fail('segment-config-budget');
  let bytes; try { bytes = Buffer.byteLength(JSON.stringify(input)); } catch { fail('invalid-segment-config'); }
  if (bytes > SEGMENT_LIMITS.bytes) fail('segment-config-budget');
  const ids = new Set(), entries = [], segments = [], conflicts = new Map();
  for (const raw of input.segments) {
    keys(raw, ['id', 'name', 'cidrs', 'vlanId', 'color', 'icon', 'priority']);
    if (typeof raw.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(raw.id) || raw.id.toLowerCase() === 'unassigned' || ids.has(raw.id)) fail('invalid-segment-id');
    ids.add(raw.id);
    if (!Array.isArray(raw.cidrs) || !raw.cidrs.length || raw.cidrs.length > SEGMENT_LIMITS.cidrsPerSegment) fail('segment-cidr-budget');
    const priority = raw.priority === undefined ? 0 : raw.priority, vlanId = raw.vlanId === undefined ? null : raw.vlanId, icon = raw.icon === undefined ? 'network' : raw.icon, color = raw.color === undefined ? '#64748b' : raw.color;
    if (!Number.isInteger(priority) || priority < -1000 || priority > 1000) fail('invalid-segment-priority');
    if (vlanId !== null && (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094)) fail('invalid-segment-vlan');
    if (!SEGMENT_ICONS.includes(icon) || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) fail('invalid-segment-appearance');
    const cidrs = [], local = new Set();
    for (const value of raw.cidrs) {
      const parsed = cidrParts(value);
      if (local.has(parsed.cidr)) fail('duplicate-segment-cidr'); local.add(parsed.cidr);
      const conflictKey = parsed.cidr + '@' + priority;
      if (conflicts.has(conflictKey)) fail('ambiguous-segment-cidr'); conflicts.set(conflictKey, raw.id);
      cidrs.push(parsed.cidr); entries.push({ ...parsed, priority, id: raw.id });
      if (entries.length > SEGMENT_LIMITS.cidrs) fail('segment-cidr-budget');
    }
    segments.push(Object.freeze({ id: raw.id, name: text(raw.name, 64), cidrs: Object.freeze(cidrs), vlanId, color: color.toLowerCase(), icon, priority }));
  }
  entries.sort((a, b) => b.prefix - a.prefix || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const config = Object.freeze({ version: 1, segments: Object.freeze(segments) });
  if (Buffer.byteLength(JSON.stringify(config)) > SEGMENT_LIMITS.bytes) fail('segment-config-budget');
  // Bounded by 256 CIDRs, no growing per-client cache or inferred device identity.
  function classify(observedAddress) {
    const parsed = addressParts(observedAddress), address = parsed ? addressString(parsed.value, parsed.family) : null;
    const entry = parsed && entries.find(item => item.family === parsed.family && (parsed.value & item.mask) === item.network);
    return Object.freeze({ status: entry ? 'assigned' : 'unassigned', segmentId: entry ? entry.id : null,
      matchedCidr: entry ? entry.cidr : null, address, family: parsed?.family ?? null,
      reason: entry ? 'configured-cidr' : observedAddress == null || observedAddress === '' ? 'missing-address' : parsed ? 'no-matching-cidr' : 'invalid-address',
      identityScope: 'observed-address-only' });
  }
  return Object.freeze({ config, classify });
}
