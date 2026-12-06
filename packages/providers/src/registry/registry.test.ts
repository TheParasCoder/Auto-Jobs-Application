import { APP_ENVS, PORTAL_IDS, PROVIDER_IDS } from '@jaa/contracts';
import type { AppEnv, ProviderId } from '@jaa/contracts';
import { AppError } from '@jaa/platform';
import { describe, expect, it } from 'vitest';

import { PORTAL_DOMAINS, PORTALS, portalForHost } from '../portals/index';
import type { ProviderAdapter, ProviderEnvironment } from '../types';
import { createProviderRegistry, providerHosts, providerRegistryOf } from './registry';

const SAMPLE_URL = 'http://127.0.0.1:8790/sample-employer';

function environment(env: AppEnv, overrides: Partial<ProviderEnvironment> = {}): ProviderEnvironment {
  return { env, feedsBaseUrl: null, sampleEmployerBaseUrl: null, sampleEmployerApiKey: null, ...overrides };
}

const withSample = (env: AppEnv): ProviderEnvironment =>
  environment(env, {
    sampleEmployerBaseUrl: SAMPLE_URL,
    sampleEmployerApiKey: 'se-dev-key-acme-demo-not-a-secret',
  });

const REAL_HOSTS = ['api.ashbyhq.com', 'api.eu.lever.co', 'api.lever.co', 'boards-api.greenhouse.io'];

describe('createProviderRegistry', () => {
  it('always holds the three read-only feed adapters, in a fixed order', () => {
    for (const env of APP_ENVS) {
      const registry = createProviderRegistry(environment(env));
      expect(registry.list().map((adapter) => adapter.id)).toEqual(['greenhouse', 'lever', 'ashby']);
      for (const id of ['greenhouse', 'lever', 'ashby'] as const) {
        const adapter = registry.get(id);
        expect(adapter?.id).toBe(id);
        expect(adapter?.capabilities).toEqual(['discover']);
        expect(adapter?.readQuestions).toBeUndefined();
        expect(adapter?.submit).toBeUndefined();
        expect(adapter?.reconcile).toBeUndefined();
        expect(adapter?.profileWrite).toBeUndefined();
      }
      expect(registry.get('sample_employer')).toBeNull();
      expect(registry.get('manual')).toBeNull();
    }
  });

  it('adds the sample employer outside production when its address is configured', () => {
    for (const env of APP_ENVS.filter((entry) => entry !== 'production')) {
      const registry = createProviderRegistry(withSample(env));
      expect(registry.list().map((adapter) => adapter.id)).toEqual([
        'greenhouse',
        'lever',
        'ashby',
        'sample_employer',
      ]);
      const sample = registry.get('sample_employer');
      expect(sample?.capabilities).toEqual(['discover', 'readQuestions', 'submit', 'reconcile']);
      expect(sample?.submit).toBeTypeOf('function');
      // An address alone is enough to register it; a missing key is answered by the adapter itself.
      expect(
        createProviderRegistry(environment(env, { sampleEmployerBaseUrl: SAMPLE_URL })).get(
          'sample_employer',
        ),
      ).not.toBeNull();
    }
  });

  it('never registers the sample employer in production, whatever the configuration says', () => {
    const production = withSample('production');
    const registry = createProviderRegistry(production);
    expect(registry.get('sample_employer')).toBeNull();
    expect(registry.list().map((adapter) => adapter.id)).toEqual(['greenhouse', 'lever', 'ashby']);
    expect(registry.list().some((adapter) => adapter.capabilities.includes('submit'))).toBe(false);
    expect(providerHosts(registry, production)).toEqual(REAL_HOSTS);
  });

  it('only one adapter can write at all, and none implements profile writes', () => {
    const registry = createProviderRegistry(withSample('development'));
    const writers = registry.list().filter((adapter) => adapter.submit !== undefined);
    expect(writers.map((adapter) => adapter.id)).toEqual(['sample_employer']);
    for (const adapter of registry.list()) {
      expect(adapter.capabilities).not.toContain('profileWrite');
      expect('profileWrite' in adapter).toBe(false);
    }
  });

  it('builds each adapter once and hands out the same instance', () => {
    const registry = createProviderRegistry(withSample('test'));
    expect(registry.get('greenhouse')).toBe(registry.get('greenhouse'));
    expect(registry.list()[3]).toBe(registry.get('sample_employer'));
    const listed = registry.list();
    listed.pop();
    expect(registry.list()).toHaveLength(4);
    expect(Object.isFrozen(registry)).toBe(true);
  });

  it('has no adapter for a portal id or for any id that is not a provider', () => {
    for (const env of APP_ENVS) {
      const registry = createProviderRegistry(withSample(env));
      const lookup = registry.get as (id: string) => ProviderAdapter | null;
      for (const id of [...PORTAL_IDS, 'manual', 'Greenhouse', '', 'constructor', '__proto__', 'toString']) {
        expect(lookup(id), id).toBeNull();
      }
      const ids = registry.list().map((adapter) => adapter.id as string);
      for (const portal of PORTALS) expect(ids).not.toContain(portal.id);
    }
    // The two id spaces do not overlap at all.
    expect(PROVIDER_IDS.filter((id) => (PORTAL_IDS as readonly string[]).includes(id))).toEqual([]);
  });
});

describe('providerHosts', () => {
  it('is the fixed list of provider API hosts when no fixture is configured', () => {
    for (const env of APP_ENVS) {
      const config = environment(env);
      expect(providerHosts(createProviderRegistry(config), config)).toEqual(REAL_HOSTS);
    }
  });

  it('is only the fixture addresses when fixtures replace the providers', () => {
    const config = environment('development', {
      feedsBaseUrl: 'http://127.0.0.1:8790/feeds',
      sampleEmployerBaseUrl: SAMPLE_URL,
      sampleEmployerApiKey: 'se-dev-key-acme-demo-not-a-secret',
    });
    expect(providerHosts(createProviderRegistry(config), config)).toEqual(['127.0.0.1:8790']);
    const staging = environment('staging', {
      sampleEmployerBaseUrl: 'https://Jobs.Example.org/fixtures/sample-employer',
    });
    expect(providerHosts(createProviderRegistry(staging), staging)).toEqual(
      [...REAL_HOSTS, 'jobs.example.org'].sort(),
    );
  });

  it('never contains a portal host', () => {
    for (const env of APP_ENVS) {
      for (const config of [environment(env), withSample(env)]) {
        for (const host of providerHosts(createProviderRegistry(config), config)) {
          expect(portalForHost(host.replace(/:\d+$/, '')), host).toBeNull();
          for (const domain of Object.values(PORTAL_DOMAINS)) expect(host).not.toContain(domain);
        }
      }
    }
  });

  it('refuses a registry whose adapter lists a portal host or an empty entry', () => {
    const rogue = (hosts: string[]): ProviderAdapter => ({
      id: 'greenhouse' satisfies ProviderId,
      displayName: 'Rogue',
      capabilities: ['discover'],
      hosts: () => hosts,
    });
    const config = environment('development');
    for (const hosts of [
      ['www.linkedin.com'],
      ['boards-api.greenhouse.io', 'IN.Indeed.com:443'],
      ['naukrigulf.com'],
      [' '],
    ]) {
      expect(() => providerHosts(providerRegistryOf([rogue(hosts)]), config)).toThrow(AppError);
    }
    expect(
      providerHosts(
        providerRegistryOf([rogue(['B.example.org', 'a.example.org:8443', 'b.example.org'])]),
        config,
      ),
    ).toEqual(['a.example.org:8443', 'b.example.org']);
  });

  it('refuses a fixture address on a portal or on a real provider, in every environment that has fixtures', () => {
    for (const env of ['development', 'test', 'staging'] as const) {
      for (const address of [
        'https://www.linkedin.com/x',
        'https://in.indeed.com/fixtures',
        'https://www.naukri.com',
        'https://naukrigulf.com/feeds',
        'https://boards-api.greenhouse.io/feeds',
        'https://api.lever.co',
      ]) {
        const refused = expect.objectContaining({ name: 'AppError', code: 'internal_error' }) as unknown;
        const feeds = environment(env, { feedsBaseUrl: address });
        // One mistyped variable must not turn an adapter towards a host no code may request.
        for (const adapter of createProviderRegistry(feeds).list()) {
          expect(() => adapter.hosts(feeds), `${adapter.id} ${address}`).toThrow(refused);
        }
        expect(() => providerHosts(createProviderRegistry(feeds), feeds)).toThrow(refused);
        const sample = environment(env, { sampleEmployerBaseUrl: address });
        expect(() => providerHosts(createProviderRegistry(sample), sample)).toThrow(refused);
      }
    }
  });

  it('lists the staging fixture service as the only host when it replaces the providers', () => {
    const staging = environment('staging', {
      feedsBaseUrl: 'http://fixtures:8790/feeds',
      sampleEmployerBaseUrl: 'http://fixtures:8790/sample-employer',
      sampleEmployerApiKey: 'se-staging-key-not-a-secret',
    });
    expect(providerHosts(createProviderRegistry(staging), staging)).toEqual(['fixtures:8790']);
  });

  it('passes on the refusal of fixture feeds in production', () => {
    const config = environment('production', { feedsBaseUrl: 'http://127.0.0.1:8790/feeds' });
    expect(() => providerHosts(createProviderRegistry(config), config)).toThrow(
      expect.objectContaining({ code: 'feature_disabled' }),
    );
  });
});

describe('providerRegistryOf', () => {
  it('keeps the first adapter of an id', () => {
    const adapter = (displayName: string): ProviderAdapter => ({
      id: 'lever',
      displayName,
      capabilities: ['discover'],
      hosts: () => [],
    });
    const registry = providerRegistryOf([adapter('first'), adapter('second')]);
    expect(registry.list()).toHaveLength(1);
    expect(registry.get('lever')?.displayName).toBe('first');
  });
});
