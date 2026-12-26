import { describe, it, expect, vi, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createLocalGeoProvider } from '../server/local-geo-provider.js';
import GeoService from '../server/geo-service.js';
import { isPublicAddress } from '../server/ip-address.js';

const fixture = name => fileURLToPath(new URL(`./fixtures/mmdb/${name}`, import.meta.url));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('local GeoIP and ASN', () => {
  it('reads real MMDB city records and retains source metadata', async () => {
    const provider = await createLocalGeoProvider({ geographyFile: fixture('GeoIP2-City-Test.mmdb') });
    const result = await provider.lookup('81.2.69.160');
    expect(result.country).toBe('United Kingdom');
    expect(result.countryCode).toBe('GB');
    expect(result.city).toBe('London');
    expect(result.lat).toBe(51.5142);
    expect(result.geoSource).toBe('GeoIP2-City');
    expect(provider.status().geography.state).toBe('ready');
  });
  it('reads country and ASN databases without inventing coordinates', async () => {
    const provider = await createLocalGeoProvider({
      geographyFile: fixture('GeoIP2-Country-Test.mmdb'), asnFile: fixture('GeoLite2-ASN-Test.mmdb')
    });
    const city = await provider.lookup('81.2.69.160');
    expect(city.countryCode).toBe('GB');
    expect(city.lat).toBeNull();
    expect(city.lng).toBeNull();
    const network = await provider.lookup('1.0.0.1');
    expect(network.asn).toBe(15169);
    expect(network.organization).toBe('Google Inc.');
  });
  it('keeps missing or invalid local databases offline', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const provider = await createLocalGeoProvider({ geographyFile: fixture('missing.mmdb'),
      asnFile: fixture('LICENSE-MIT') });
    expect(provider.status().geography.state).toBe('unavailable');
    expect(provider.status().asn.state).toBe('unavailable');
    expect(await provider.lookup('8.8.8.8')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('enforces a combined database buffer budget', async () => {
    const provider = await createLocalGeoProvider({ geographyFile: fixture('GeoIP2-City-Test.mmdb'),
      asnFile: fixture('GeoLite2-ASN-Test.mmdb'), maxDatabaseBytes: 20000 });
    expect(provider.status().geography.state).toBe('ready');
    expect(provider.status().asn.state).toBe('unavailable');
  });
});

describe('privacy and cache', () => {
  it('excludes local, special and mapped IPv4/IPv6 from enrichment', () => {
    for (const ip of ['10.0.0.1', '198.19.2.3', '100.64.1.1', '192.0.2.1',
      'fe90::1', 'fd12::1', 'fc12::1', 'ff02::1', '::ffff:192.168.1.1',
      '::ffff:c0a8:101', '2001:db8::1', '3fff::1', 'invalid']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2001:4860:4860::8888')).toBe(true);
  });
  it('defaults to no remote requests and rejects direct remote lookup', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const service = new GeoService(45, 9);
    expect(await service.lookup('8.8.8.8')).toBeNull();
    await expect(service.apiLookup('8.8.8.8')).rejects.toThrow('disabled');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('deduplicates concurrent local lookups and expires bounded cache entries', async () => {
    vi.useFakeTimers();
    const lookup = vi.fn().mockResolvedValue({ country: 'Italy', lat: 45, lng: 9 });
    const service = new GeoService(45, 9, { provider: { lookup }, cacheTtl: 1000, maxCacheSize: 1 });
    await Promise.all([service.lookup('8.8.8.8'), service.lookup('8.8.8.8')]);
    expect(lookup).toHaveBeenCalledTimes(1);
    await service.lookup('8.8.8.8');
    expect(lookup).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1001);
    await service.lookup('8.8.8.8');
    expect(lookup).toHaveBeenCalledTimes(2);
    await service.lookup('1.1.1.1');
    expect(service.cache.size).toBe(1);
  });
  it('remote opt-in submits only the public destination address', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, async json() {
      return { status: 'success', lat: 45, lon: 9, country: 'Italy', city: 'Milan' };
    } });
    const service = new GeoService(45, 9, { remoteEnabled: true, apiUrl: 'https://geo.fixture.invalid/json' });
    expect((await service.lookup('8.8.8.8')).geoSource).toBe('remote');
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('https://geo.fixture.invalid/json/8.8.8.8?fields=status,message,lat,lon,city,country');
    expect(options.method).toBe('GET');
    expect(options.body).toBeUndefined();
    await service.lookup('::ffff:192.168.1.1');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
