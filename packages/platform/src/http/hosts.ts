// Host-name classification shared by the hardened fetch and the configuration rules, so the two
// cannot disagree about what "a private name" is.
import { BlockList, isIP } from 'node:net';

/** Suffixes of names that only resolve inside a private network, or never resolve at all. */
export const PRIVATE_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.corp',
  '.home.arpa',
  '.test',
  '.example',
  '.invalid',
  '.onion',
] as const;

/**
 * 00-overview section 4 rule 6: the four link-only portals. No server code may request these
 * registrable domains or any sub-domain of them, whatever an allowlist says.
 */
export const RESTRICTED_PORTAL_DOMAINS = [
  'linkedin.com',
  'indeed.com',
  'naukri.com',
  'naukrigulf.com',
] as const;

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

// Where a service of the deployment's own private network may live. Link-local space is
// deliberately absent: it holds the cloud metadata address.
const PRIVATE_NETWORK = new BlockList();
for (const [network, prefix] of [
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  PRIVATE_NETWORK.addSubnet(network, prefix, 'ipv4');
}
PRIVATE_NETWORK.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETWORK.addAddress('::1', 'ipv6');

/** An address literal in 10/8, 172.16/12, 192.168/16, loopback or fc00::/7 (also as IPv4-mapped IPv6). */
export function isPrivateNetworkAddress(address: string): boolean {
  try {
    const version = isIP(address);
    if (version === 4) return PRIVATE_NETWORK.check(address, 'ipv4');
    return version === 6 && PRIVATE_NETWORK.check(address, 'ipv6');
  } catch {
    return false;
  }
}

/** Lower case, without IPv6 brackets and without trailing dots. */
export function normaliseHostName(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  if (lower.startsWith('[') && lower.endsWith(']')) return lower.slice(1, -1);
  return lower.replace(/\.+$/, '');
}

export function isLoopbackAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return LOOPBACK.check(address, 'ipv4');
  return version === 6 && LOOPBACK.check(address, 'ipv6');
}

/** `localhost` or a loopback address literal. Expects a normalised host. */
export function isLoopbackHostName(host: string): boolean {
  return host === 'localhost' || isLoopbackAddress(host);
}

/** A single-label name (`storage`, `localhost`) or one under a private suffix. Expects a normalised host. */
export function isPrivateHostName(host: string): boolean {
  return !host.includes('.') || PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** One of the restricted portal domains or a sub-domain of one. Expects a normalised host. */
export function isRestrictedPortalHost(host: string): boolean {
  return RESTRICTED_PORTAL_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}
