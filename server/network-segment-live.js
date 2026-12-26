import { normalizeSegmentAssignment } from '../public/network-segment-live.js';
// Called once before any asynchronous enrichment; no IO and no raw-ledger change.
export function captureSegmentAssignment(settings, observedClient) {
 if (!settings) return undefined;
 const {revision,config} = settings.snapshot(), match = settings.classify(observedClient);
 const segment = match.segmentId ? config.segments.find(s => s.id === match.segmentId) : null;
 return normalizeSegmentAssignment({version:1,revision,scope:'prepared-observed-source',segmentId:match.segmentId,status:match.status,reason:match.reason,
  name:segment?.name ?? 'Unassigned',color:segment?.color ?? '#64748b'});
}
