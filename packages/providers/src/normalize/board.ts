import { AppError } from '@jaa/platform';

import { portalForHost } from '../portals/portals';
import type { ProviderEnvironment } from '../types';
import type { FeedProviderId } from './route';

/**
 * A board identifier becomes a URL path segment, so it is matched against a strict pattern before
 * anything is requested: letters, digits and inner ". _ -", at most 100 characters, no "..".
 */
export const BOARD_TOKEN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;

export function isValidBoardToken(token: string): boolean {
  return BOARD_TOKEN_PATTERN.test(token) && !token.includes('..');
}

export interface FeedEndpoint {
  /** Origin (plus the fixture prefix) the provider's real paths are appended to. No trailing slash. */
  baseUrl: string;
  /** The allowlist for the hardened fetch. */
  hosts: string[];
  allowLoopbackHttp: boolean;
  fixture: boolean;
  /**
   * For the hardened fetch (`trustedInternalOrigins`): the fixture server's own origin, so that a
   * service of the deployment's private network such as `http://fixtures:8790` can be reached.
   * Always empty for a real provider, and so always empty in production.
   */
  trustedInternalOrigins: string[];
}

/**
 * Registrable domains of the real providers. A fixture address on one of them (or on a link-only
 * portal) is a configuration mistake that would send fixture-shaped requests to a real service.
 */
export const REAL_PROVIDER_DOMAINS = ['greenhouse.io', 'lever.co', 'ashbyhq.com'] as const;

/**
 * Parses a configured fixture address (feeds or sample employer; never used in production). Throws
 * `internal_error` unless it is a plain http(s) URL whose host is neither one of the four link-only
 * portals nor a real provider: the rule "no code requests a portal" must not depend on an operator
 * never mistyping one variable. `what` names the address in the message.
 */
export function parseFixtureAddress(value: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw new AppError('internal_error', `${what} is not a valid URL.`, { cause });
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new AppError('internal_error', `${what} is not a plain http(s) URL.`);
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if (portalForHost(host) !== null) {
    throw new AppError('internal_error', `${what} must not be a job portal.`);
  }
  if (REAL_PROVIDER_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new AppError('internal_error', `${what} must not be a real provider host.`);
  }
  return url;
}

/**
 * Where a provider's listing API lives in this environment. With `feedsBaseUrl` set, the fixture
 * server stands in for the provider at `<feedsBaseUrl>/<provider>`; that is refused in production,
 * whatever the configuration says. Otherwise the fixed real origin and host list are used.
 */
export function resolveFeedEndpoint(
  environment: ProviderEnvironment,
  provider: FeedProviderId,
  real: { origin: string; hosts: readonly string[] },
): FeedEndpoint {
  if (environment.feedsBaseUrl === null) {
    return {
      baseUrl: real.origin,
      hosts: [...real.hosts],
      allowLoopbackHttp: false,
      fixture: false,
      trustedInternalOrigins: [],
    };
  }
  if (environment.env === 'production') {
    throw new AppError('feature_disabled', 'Fixture feeds cannot be used in production.');
  }
  const url = parseFixtureAddress(environment.feedsBaseUrl, 'The fixture feed address');
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}/${provider}`,
    hosts: [url.host],
    // The hardened fetch still limits plain http to loopback hosts ...
    allowLoopbackHttp: url.protocol === 'http:',
    fixture: true,
    // ... and to this one origin, and only when its host is a private name (`fixtures`, `x.internal`).
    trustedInternalOrigins: [url.origin],
  };
}
