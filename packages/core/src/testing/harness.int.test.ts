import { killSwitches, providerGrants, sourceBoards, users } from '@jaa/db';
import { SEED } from '@jaa/fixtures/seed';
import { createTestConfig } from '@jaa/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAppContext, providerEnvironmentFromConfig } from '../context';
import { createTestContext, seedDemo } from './index';
import type { TestContext } from './index';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
});
afterAll(async () => {
  await t.close();
});

describe('createTestContext', () => {
  it('wires the config to fixture servers that answer', async () => {
    const { fixtures, env } = t.ctx.config;
    expect(env).toBe('test');
    expect(fixtures).toMatchObject({
      enabled: true,
      feedsBaseUrl: t.servers.feeds.url,
      sampleEmployerBaseUrl: t.servers.sampleEmployer.url,
    });
    expect(t.ctx.providerEnvironment).toEqual({
      env: 'test',
      feedsBaseUrl: t.servers.feeds.url,
      sampleEmployerBaseUrl: t.servers.sampleEmployer.url,
      sampleEmployerApiKey: fixtures.sampleEmployerApiKey,
    });
    const feed = await fetch(`${t.servers.feeds.url}/greenhouse/v1/boards/acmenetworks/jobs`);
    expect(feed.status).toBe(200);
    // The sample employer's control surface is available to tests.
    expect(t.servers.sampleEmployer.control.stats().acceptedTotal).toBe(0);
    expect(t.servers.oidc).toBeNull();
    expect(t.ctx.config.auth.google).toBeNull();
  });

  it('uses the fake clock everywhere and captures logs', () => {
    const before = t.ctx.clock.now().getTime();
    t.clock.advance(5_000);
    expect(t.ctx.clock.now().getTime()).toBe(before + 5_000);
    t.ctx.logger.info('harness check', { count: 1 });
    expect(t.logger.entries.at(-1)).toMatchObject({ message: 'harness check', fields: { count: 1 } });
  });

  it('applies the demo seed: users, boards, fixture grants, kill switch off', async () => {
    const seededUsers = await t.ctx.db.select().from(users);
    expect(seededUsers.map((user) => user.subject).sort()).toEqual(['demo-candidate-1', 'demo-candidate-2']);
    expect(seededUsers.every((user) => user.issuer === SEED.issuer && user.status === 'active')).toBe(true);
    expect(Object.keys(t.seeded.users).sort()).toEqual(['demo-candidate-1', 'demo-candidate-2']);

    const boards = await t.ctx.db.select().from(sourceBoards);
    expect(boards.map((board) => `${board.provider}/${board.tenant}`).sort()).toEqual(
      [
        'ashby/globex',
        'ashby/initech',
        'greenhouse/acmenetworks',
        'lever/globexsystems',
        'lever/umbrella-offline',
        'sample_employer/acme-demo',
      ].sort(),
    );
    expect(
      boards.every((board) => board.isFixture && board.enabled && board.allowedUseConfirmedAt !== null),
    ).toBe(true);
    expect(t.seeded.boards['sample_employer/acme-demo']).toBeDefined();

    const grants = await t.ctx.db.select().from(providerGrants);
    expect(grants.map((grant) => grant.capability).sort()).toEqual([
      'discover',
      'readQuestions',
      'reconcile',
      'submit',
    ]);
    expect(
      grants.every(
        (grant) =>
          grant.provider === 'sample_employer' &&
          grant.tenant === 'acme-demo' &&
          grant.environment === 'test' &&
          grant.isFixture &&
          grant.revokedAt === null,
      ),
    ).toBe(true);
    expect(await t.ctx.db.select().from(killSwitches)).toMatchObject([{ scope: 'global', engaged: false }]);
  });

  it('can be seeded again without duplicates and without touching an engaged kill switch', async () => {
    await t.ctx.db.update(killSwitches).set({ engaged: true });
    const again = await seedDemo(t.ctx);
    expect(again).toEqual(t.seeded);
    expect(await t.ctx.db.select().from(users)).toHaveLength(2);
    expect(await t.ctx.db.select().from(sourceBoards)).toHaveLength(6);
    expect(await t.ctx.db.select().from(providerGrants)).toHaveLength(4);
    expect(await t.ctx.db.select().from(killSwitches)).toMatchObject([{ scope: 'global', engaged: true }]);
    await t.ctx.db.update(killSwitches).set({ engaged: false });
  });

  it('refuses to seed demo data in production', async () => {
    const production = { ...t.ctx, config: { ...t.ctx.config, env: 'production' as const } };
    await expect(seedDemo(production)).rejects.toMatchObject({ code: 'feature_disabled' });
  });
});

describe('createAppContext', () => {
  it('builds database, storage, registry and queue from configuration and closes what it created', async () => {
    const { ctx, close } = await createAppContext(createTestConfig());
    try {
      expect(ctx.providers.list().map((adapter) => adapter.id)).toEqual(
        expect.arrayContaining(['greenhouse', 'lever', 'ashby']),
      );
      expect(ctx.providers.get('greenhouse')?.capabilities).toEqual(['discover']);
      // No fixtures configured: adapters see no fixture endpoints.
      expect(ctx.providerEnvironment).toEqual({
        env: 'test',
        feedsBaseUrl: null,
        sampleEmployerBaseUrl: null,
        sampleEmployerApiKey: null,
      });
      await ctx.storage.put('probe/key', Buffer.from('x'), { contentType: 'text/plain' });
      expect(await ctx.storage.head('probe/key')).not.toBeNull();
      const result = await ctx.db.execute<{ one: number }>('select 1 as one');
      expect(result.rows[0]?.one).toBe(1);
    } finally {
      await close();
      await close();
    }
  });

  it('never hands fixture endpoints to adapters in production', () => {
    const config = createTestConfig({
      env: 'production',
      fixtures: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:1',
        feedsBaseUrl: 'http://127.0.0.1:1/feeds',
        sampleEmployerBaseUrl: 'http://127.0.0.1:1/sample-employer',
        sampleEmployerApiKey: 'se-dev-key-acme-demo-not-a-secret',
      },
    });
    expect(providerEnvironmentFromConfig(config)).toEqual({
      env: 'production',
      feedsBaseUrl: null,
      sampleEmployerBaseUrl: null,
      sampleEmployerApiKey: null,
    });
  });
});
