import { AppError } from '@jaa/platform';

import { createAshbyAdapter } from '../ashby/adapter';
import { createGreenhouseAdapter } from '../greenhouse/adapter';
import { createLeverAdapter } from '../lever/adapter';
import type { FeedAdapterOptions } from '../normalize/feed';
import { portalForHost } from '../portals/portals';
import { createSampleEmployerAdapter } from '../sample-employer/adapter';
import type { SampleEmployerAdapterOptions } from '../sample-employer/adapter';
import { sampleEmployerAvailable } from '../sample-employer/endpoint';
import type { ProviderAdapter, ProviderEnvironment, ProviderRegistry } from '../types';

export interface ProviderRegistryOptions {
  /** Passed to the Greenhouse, Lever and Ashby adapters (tests pass `sleep` and `random`). */
  feeds?: FeedAdapterOptions;
  sampleEmployer?: SampleEmployerAdapterOptions;
}

/** A registry over a fixed list of adapters. The first adapter of an id wins; nothing is loaded at run time. */
export function providerRegistryOf(adapters: readonly ProviderAdapter[]): ProviderRegistry {
  const byId = new Map<string, ProviderAdapter>();
  for (const adapter of adapters) {
    if (!byId.has(adapter.id)) byId.set(adapter.id, adapter);
  }
  return Object.freeze({
    // A Map lookup, so an id that is no provider (a portal id, "manual", "__proto__") is simply absent.
    get: (id: string) => byId.get(id) ?? null,
    list: () => [...byId.values()],
  });
}

/**
 * The bundled adapters for this environment, built once per process (each adapter owns its rate
 * limiter). Greenhouse, Lever and Ashby are always present and can only discover. The sample
 * employer, the one integration that can submit, is a fixture: it is registered only outside
 * production and only when its address is configured. `manual` and the four portals have no adapter.
 */
export function createProviderRegistry(
  environment: ProviderEnvironment,
  options: ProviderRegistryOptions = {},
): ProviderRegistry {
  const adapters: ProviderAdapter[] = [
    createGreenhouseAdapter(options.feeds),
    createLeverAdapter(options.feeds),
    createAshbyAdapter(options.feeds),
  ];
  if (sampleEmployerAvailable(environment)) {
    adapters.push(createSampleEmployerAdapter(options.sampleEmployer));
  }
  return providerRegistryOf(adapters);
}

/**
 * Every host (`host` or `host:port`) the registered adapters may contact in this environment:
 * the complete outbound allowlist of the provider layer, sorted and without repeats. Throws when an
 * adapter's configuration is not allowed here (fixture feeds in production) and, as a last line of
 * defence, when a link-only portal host ever shows up in an adapter's list.
 */
export function providerHosts(registry: ProviderRegistry, environment: ProviderEnvironment): string[] {
  const hosts = new Set<string>();
  for (const adapter of registry.list()) {
    for (const host of adapter.hosts(environment)) {
      const entry = host.trim().toLowerCase();
      const name = entry.replace(/:\d+$/, '');
      if (entry === '' || portalForHost(name) !== null) {
        throw new AppError('internal_error', 'A provider adapter lists a host it must never contact.');
      }
      hosts.add(entry);
    }
  }
  return [...hosts].sort();
}
