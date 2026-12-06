import { AppError } from '@jaa/platform';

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
    return { baseUrl: real.origin, hosts: [...real.hosts], allowLoopbackHttp: false, fixture: false };
  }
  if (environment.env === 'production') {
    throw new AppError('feature_disabled', 'Fixture feeds cannot be used in production.');
  }
  let url: URL;
  try {
    url = new URL(environment.feedsBaseUrl);
  } catch (cause) {
    throw new AppError('internal_error', 'The fixture feed address is not a valid URL.', { cause });
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new AppError('internal_error', 'The fixture feed address is not a plain http(s) URL.');
  }
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}/${provider}`,
    hosts: [url.host],
    // The hardened fetch still limits plain http to loopback hosts.
    allowLoopbackHttp: url.protocol === 'http:',
    fixture: true,
  };
}
