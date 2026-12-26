import { BlockList, isIP } from 'node:net';

const excluded4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) excluded4.addSubnet(network, prefix, 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const excluded6 = new BlockList();
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]
]) excluded6.addSubnet(network, prefix, 'ipv6');

// Conservative enrichment policy. Special-purpose, translated and mapped
// addresses remain unknown instead of being submitted to a remote provider.
export function isPublicAddress(ip) {
  const family = isIP(ip);
  if (family === 4) return !excluded4.check(ip, 'ipv4');
  if (family === 6) return global6.check(ip, 'ipv6') && !excluded6.check(ip, 'ipv6');
  return false;
}
