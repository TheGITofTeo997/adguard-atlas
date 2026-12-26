const reasons = ['configured-cidr','missing-address','invalid-address','no-matching-cidr'];
export function normalizeSegmentAssignment(value) {
 if (value === undefined) return null;
 if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['version','revision','scope','segmentId','status','reason','name','color'].includes(k)) || value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || value.scope !== 'prepared-observed-source' || !reasons.includes(value.reason) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 64 || /[\p{Cc}\p{Cf}]/u.test(value.name) || typeof value.color !== 'string' || !/^#[a-f0-9]{6}$/.test(value.color)) throw TypeError('Invalid segment assignment');
 if (value.status === 'assigned') {
  if (typeof value.segmentId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(value.segmentId) || value.segmentId.toLowerCase() === 'unassigned' || value.reason !== 'configured-cidr') throw TypeError('Invalid segment assignment');
 } else if (value.status !== 'unassigned' || value.segmentId !== null || value.reason === 'configured-cidr' || value.name !== 'Unassigned' || value.color !== '#64748b') throw TypeError('Invalid segment assignment');
 return Object.freeze({version:1,revision:value.revision,scope:value.scope,segmentId:value.segmentId,status:value.status,reason:value.reason,name:value.name,color:value.color});
}
export function segmentFilterKey(assignment) { return assignment ? assignment.segmentId ?? 'unassigned' : undefined; }
