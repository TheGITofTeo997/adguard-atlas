import { describe, it, expect } from 'vitest';
import { QueryTracker } from '../public/query-tracker.js';
import { DNSPoller } from '../server/dns-poller.js';

describe('live query identity', () => {
  it('counts a three-answer event once while retaining all destination messages', async () => {
    const poller = new DNSPoller({}, { getSource() { return {}; }, async lookup() {
      return { lat: 45, lng: 9, country: 'Italy' };
    } }, {});
    const messages = [];
    poller.activeConnections.set({ readyState: 1, bufferedAmount: 0,
      send(value) { messages.push(JSON.parse(value)); } }, 0);
    await poller.processDNSEntry({ timestamp: new Date(), domain: 'fixture.example', type: 'A',
      answer: ['1.1.1.1', '8.8.8.8', '9.9.9.9'] });
    expect(messages).toHaveLength(3);
    const tracker = new QueryTracker();
    expect(messages.filter(message => tracker.accept(message.queryId))).toHaveLength(1);
    expect(new Set(messages.map(message => message.queryId)).size).toBe(1);
  });
  it('bounds retained identities and accepts messages from old servers', () => {
    const tracker = new QueryTracker(2);
    expect(tracker.accept('a')).toBe(true);
    expect(tracker.accept('b')).toBe(true);
    expect(tracker.accept('b')).toBe(false);
    expect(tracker.accept('c')).toBe(true);
    expect(tracker.seen.size).toBe(2);
    expect(tracker.accept('a')).toBe(true);
    expect(tracker.accept(undefined)).toBe(true);
    expect(tracker.accept('x'.repeat(257))).toBe(true);
    expect(tracker.seen.size).toBe(2);
  });
});
