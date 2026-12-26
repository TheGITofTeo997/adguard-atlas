import fs from 'node:fs/promises';
import { open } from 'maxmind';
import { isPublicAddress } from './ip-address.js';

const clean = value => typeof value === 'string' ? value.trim().slice(0, 100) : null;
const names = new Intl.DisplayNames(['en'], { type: 'region' });

async function loadDatabase(file, kind, cacheEntries, maxBytes) {
  if (!file) return { reader: null, status: { state: 'unconfigured' } };
  try {
    const stat = await fs.stat(file);
    // Bound the database buffers independently of the entry cache.
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('database size');
    const reader = await open(file, { cache: { max: Math.min(cacheEntries, 10000) } });
    const type = reader.metadata.databaseType;
    if (!(kind === 'geography' ? /City|Country/i : /ASN/i).test(type)) throw new Error('database type');
    return { reader, status: { state: 'ready', type, bytes: stat.size,
      buildTime: reader.metadata.buildEpoch.toISOString(),
      stale: Date.now() - Number(reader.metadata.buildEpoch) > 90 * 86400000 } };
  } catch {
    // The public status deliberately excludes filesystem paths and errors.
    return { reader: null, status: { state: 'unavailable' } };
  }
}

export async function createLocalGeoProvider({ geographyFile, asnFile, cacheEntries = 10000,
  maxDatabaseBytes = 96 * 1024 ** 2 } = {}) {
  const geography = await loadDatabase(geographyFile, 'geography', cacheEntries, maxDatabaseBytes);
  const asn = await loadDatabase(asnFile, 'asn', cacheEntries, maxDatabaseBytes - (geography.status.bytes || 0));
  return {
    status() {
      return { mode: 'local', geography: geography.status, asn: asn.status };
    },
    async lookup(ip) {
      if (!isPublicAddress(ip)) return null;
      const geo = geography.reader?.get(ip);
      const network = asn.reader?.get(ip);
      if (!geo && !network) return null;
      const code = /^[A-Z]{2}$/.test(geo?.country?.iso_code) ? geo.country.iso_code : null;
      const lat = geo?.location?.latitude;
      const lng = geo?.location?.longitude;
      const located = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      return {
        lat: located ? lat : null, lng: located ? lng : null,
        city: clean(geo?.city?.names?.en) || 'Unknown',
        country: clean(geo?.country?.names?.en) || (code ? names.of(code) : 'Unknown'),
        countryCode: code,
        continentCode: clean(geo?.continent?.code),
        accuracyKm: located && Number.isFinite(geo?.location?.accuracy_radius) ? geo.location.accuracy_radius : null,
        asn: Number.isSafeInteger(network?.autonomous_system_number) ? network.autonomous_system_number : null,
        organization: clean(network?.autonomous_system_organization),
        geoSource: geography.reader ? geography.reader.metadata.databaseType : null,
        geoVersion: geography.status.buildTime || null,
        asnSource: asn.reader ? asn.reader.metadata.databaseType : null,
        asnVersion: asn.status.buildTime || null
      };
    }
  };
}
