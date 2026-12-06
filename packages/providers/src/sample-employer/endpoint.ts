import { AppError } from '@jaa/platform';

import { parseFixtureAddress } from '../normalize/board';
import type { ProviderEnvironment } from '../types';

export interface SampleEmployerEndpoint {
  /** Address of the service including its mount prefix. No trailing slash. */
  baseUrl: string;
  /** The allowlist for the hardened fetch: exactly the service's `host[:port]`. */
  hosts: string[];
  /** True only for a plain-http address; the hardened fetch still limits that to loopback hosts. */
  allowLoopbackHttp: boolean;
  /**
   * For the hardened fetch (`trustedInternalOrigins`): the service's own origin, so that it can be
   * reached inside the deployment's private network (`http://fixtures:8790` in staging). The
   * hardened fetch honours it only for a private host name. This endpoint never exists in production.
   */
  trustedInternalOrigins: string[];
  /** The tenant key; null when none is configured (then every authenticated call is refused locally). */
  apiKey: string | null;
}

/** What may become one URL path segment: a tenant id or a job id of the sample employer. */
const PATH_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/;

/** The service's own rule for `Idempotency-Key`. */
export const SAMPLE_EMPLOYER_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function isSampleEmployerPathId(value: string): boolean {
  return PATH_ID_PATTERN.test(value) && !value.includes('..');
}

/** True when the adapter may exist in this environment at all (the registry's rule). */
export function sampleEmployerAvailable(environment: ProviderEnvironment): boolean {
  return environment.env !== 'production' && environment.sampleEmployerBaseUrl !== null;
}

/**
 * Where the sample employer lives in this environment. It is a fixture service: asking for it in
 * production, or without a configured address, is a deployment error and throws `feature_disabled`
 * before anything is built or sent. An address that is not a plain http(s) URL, or that names a job
 * portal or a real provider, throws `internal_error`.
 */
export function resolveSampleEmployerEndpoint(environment: ProviderEnvironment): SampleEmployerEndpoint {
  if (environment.env === 'production') {
    throw new AppError('feature_disabled', 'The sample employer integration does not exist in production.');
  }
  if (environment.sampleEmployerBaseUrl === null) {
    throw new AppError('feature_disabled', 'The sample employer integration is not configured.');
  }
  const url = parseFixtureAddress(environment.sampleEmployerBaseUrl, 'The sample employer address');
  const apiKey = environment.sampleEmployerApiKey;
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
    hosts: [url.host],
    allowLoopbackHttp: url.protocol === 'http:',
    trustedInternalOrigins: [url.origin],
    apiKey: apiKey === null || apiKey.trim() === '' ? null : apiKey,
  };
}
