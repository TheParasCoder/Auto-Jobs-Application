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
export const RESTRICTED_PORTAL_DOMAINS = ['linkedin.com', 'indeed.com', 'naukri.com', 'naukrigulf.com'] as const;

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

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
