// Operator actions: the boards file, grants, kill switches and the demo seed, as services and through
// the CLI. Production must refuse fixture grants and the seed.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addGrant,
  checkCapability,
  getPolicy,
  listGrants,
  listKillSwitches,
  loadPolicyFacts,
  revokeGrant,
  seedDemoData,
  setKillSwitch,
  syncBoards,
} from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { createTestContext } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import { auditEvents, jobs, providerGrants, sourceBoards, users } from '@jaa/db';
import { TEST_ENV } from '@jaa/platform/testing';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOpsCommands } from '../src/cli/ops';
import type { ContextRunner } from '../src/cli/ops';
import { CLI_COMMANDS, runCli } from '../src/index';
import type { CliIo } from '../src/index';
import { withConfig } from './support';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

let t: TestContext;
let ctx: AppContext;
let production: AppContext;
let tmp: string;

function capture(
  env: Record<string, string | undefined> = {},
): CliIo & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, out: (line) => lines.push(line), err: (line) => errors.push(line), env };
}

/** Runs the real commands against the test context instead of one built from the environment. */
function cliWith(context: AppContext) {
  const runner: ContextRunner = (_io, action) => action(context);
  const commands = createOpsCommands(runner);
  return async (argv: string[], env: Record<string, string | undefined> = {}) => {
    const io = capture(env);
    const code = await runCli(argv, io, commands);
    return { code, out: io.lines.join('\n'), err: io.errors.join('\n') };
  };
}

interface BoardEntry {
  provider: string;
  tenant: string;
  companyName: string;
  region: string | null;
  enabled: boolean;
  allowedUse: { confirmedAt: string | null; note: string };
  refreshIntervalSeconds?: number;
}

function board(overrides: Partial<BoardEntry> = {}): BoardEntry {
  return {
    provider: 'greenhouse',
    tenant: 'examplecorp',
    companyName: 'Example Corp',
    region: null,
    enabled: true,
    allowedUse: { confirmedAt: '2026-11-01T10:00:00Z', note: 'Public Job Board API; ticket OPS-1.' },
    refreshIntervalSeconds: 21600,
    ...overrides,
  };
}

async function boardRow(provider: string, tenant: string) {
  const [row] = await ctx.db
    .select()
    .from(sourceBoards)
    .where(and(eq(sourceBoards.provider, provider as 'greenhouse'), eq(sourceBoards.tenant, tenant)));
  return row;
}

async function issuesOf(action: Promise<unknown>): Promise<{ path: string; message: string }[]> {
  try {
    await action;
  } catch (error) {
    const failure = error as { code?: string; details?: { issues?: { path: string; message: string }[] } };
    expect(failure.code).toBe('validation_failed');
    return failure.details?.issues ?? [];
  }
  throw new Error('expected the action to be refused');
}

beforeAll(async () => {
  t = await createTestContext({ now: '2026-12-06T09:00:00.000Z' });
  ctx = t.ctx;
  production = withConfig(ctx, { env: 'production' });
  tmp = await mkdtemp(path.join(os.tmpdir(), 'jaa-ops-'));
});

afterAll(async () => {
  await t.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('syncBoards', () => {
  it('loads the shipped example file: three placeholder boards, all disabled, nothing to fetch', async () => {
    const example = JSON.parse(
      await readFile(path.join(repoRoot, 'config', 'boards.example.json'), 'utf8'),
    ) as unknown;
    const result = await syncBoards(ctx, example);
    expect(result).toEqual({ created: 3, updated: 0, unchanged: 0, disabled: 0, enabled: 0, total: 3 });
    const row = await boardRow('lever', 'your-lever-site');
    expect(row).toMatchObject({
      companyName: 'Example Employer Two',
      region: 'us',
      enabled: false,
      isFixture: false,
      allowedUseConfirmedAt: null,
      refreshIntervalSeconds: 21600,
    });
    expect(await ctx.db.select().from(jobs).where(eq(jobs.kind, 'feed.refresh'))).toEqual([]);
    // The seeded fixture boards are not the operator's and were not touched.
    expect(await boardRow('greenhouse', 'acmenetworks')).toMatchObject({ enabled: true, isFixture: true });
  });

  it('creates, updates, leaves alone and disables boards so the table matches the file', async () => {
    const first = await syncBoards(ctx, {
      boards: [board(), board({ provider: 'lever', tenant: 'examplesite', region: 'eu', enabled: false })],
    });
    // The three placeholders of the previous file are no longer listed; they were disabled already.
    expect(first).toEqual({ created: 2, updated: 0, unchanged: 0, disabled: 0, enabled: 1, total: 2 });
    const created = await boardRow('greenhouse', 'examplecorp');
    expect(created).toMatchObject({
      enabled: true,
      isFixture: false,
      allowedUseNote: 'Public Job Board API; ticket OPS-1.',
    });
    expect(created?.allowedUseConfirmedAt?.toISOString()).toBe('2026-11-01T10:00:00.000Z');
    expect(created?.createdAt.toISOString()).toBe('2026-12-06T09:00:00.000Z');

    // The enabled board can be read (same policy the API and the worker use) and is queued for a refresh.
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'greenhouse',
        tenant: 'examplecorp',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: true });
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'lever',
        tenant: 'examplesite',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false });
    const refreshes = await ctx.db.select().from(jobs).where(eq(jobs.kind, 'feed.refresh'));
    expect(refreshes.map((job) => job.payload)).toEqual([{ boardId: created!.id }]);

    // Same file again: nothing changes and no second refresh is queued.
    const same = await syncBoards(ctx, {
      boards: [board(), board({ provider: 'lever', tenant: 'examplesite', region: 'eu', enabled: false })],
    });
    expect(same).toMatchObject({ created: 0, updated: 0, unchanged: 2, disabled: 0 });
    expect(await ctx.db.select().from(jobs).where(eq(jobs.kind, 'feed.refresh'))).toHaveLength(1);

    // An edit updates the row in place; a board dropped from the file is switched off, not deleted.
    t.clock.advance(60_000);
    const edited = await syncBoards(ctx, {
      boards: [
        board({
          provider: 'lever',
          tenant: 'examplesite',
          region: 'eu',
          companyName: 'Example Site Ltd',
          refreshIntervalSeconds: 3600,
        }),
      ],
    });
    expect(edited).toEqual({ created: 0, updated: 1, unchanged: 0, disabled: 1, enabled: 1, total: 1 });
    const dropped = await boardRow('greenhouse', 'examplecorp');
    expect(dropped).toMatchObject({ id: created!.id, enabled: false });
    expect(dropped?.updatedAt.toISOString()).toBe(t.clock.now().toISOString());
    expect(await boardRow('lever', 'examplesite')).toMatchObject({
      companyName: 'Example Site Ltd',
      enabled: true,
      refreshIntervalSeconds: 3600,
    });
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'greenhouse',
        tenant: 'examplecorp',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false });
    expect(await boardRow('greenhouse', 'acmenetworks')).toMatchObject({ enabled: true, isFixture: true });

    const audit = await ctx.db.select().from(auditEvents).where(eq(auditEvents.type, 'ops.boards_synced'));
    expect(audit.length).toBeGreaterThanOrEqual(3);
    expect(audit.every((row) => row.userId === null)).toBe(true);
  });

  it('drops the stored ETag when an edit changes what the postings are mapped with', async () => {
    const entry = board({ tenant: 'etagcorp', companyName: 'ETag Corp' });
    await syncBoards(ctx, { boards: [entry] });
    const row = await boardRow('greenhouse', 'etagcorp');
    await ctx.db
      .update(sourceBoards)
      .set({ etag: '"v1"', etagMappingVersion: 2 })
      .where(eq(sourceBoards.id, row!.id));

    // An edit that does not touch the mapping keeps the validator.
    await syncBoards(ctx, { boards: [{ ...entry, refreshIntervalSeconds: 7200 }] });
    expect(await boardRow('greenhouse', 'etagcorp')).toMatchObject({ etag: '"v1"', etagMappingVersion: 2 });

    // A new company name changes every posting of the board: the next refresh must read them all.
    await syncBoards(ctx, {
      boards: [{ ...entry, refreshIntervalSeconds: 7200, companyName: 'ETag Corp Ltd' }],
    });
    expect(await boardRow('greenhouse', 'etagcorp')).toMatchObject({ etag: null, etagMappingVersion: null });
  });

  it('refuses a file that breaks a rule, names where, and applies none of it', async () => {
    const before = await ctx.db.select().from(sourceBoards);
    const cases: [string, unknown, string][] = [
      [
        'enabled without a confirmation date',
        { boards: [board({ allowedUse: { confirmedAt: null, note: 'x' } })] },
        'boards.0.allowedUse.confirmedAt',
      ],
      [
        'enabled without a note',
        { boards: [board({ allowedUse: { confirmedAt: '2026-11-01T10:00:00Z', note: ' ' } })] },
        'boards.0.allowedUse.note',
      ],
      [
        'a confirmation in the future',
        { boards: [board({ allowedUse: { confirmedAt: '2027-06-01T00:00:00Z', note: 'x' } })] },
        'boards.0.allowedUse.confirmedAt',
      ],
      [
        'a confirmation that is not a date',
        { boards: [board({ allowedUse: { confirmedAt: 'last week', note: 'x' } })] },
        'boards.0.allowedUse.confirmedAt',
      ],
      ['the fixture provider', { boards: [board({ provider: 'sample_employer' })] }, 'boards.0.provider'],
      ['a portal as a provider', { boards: [board({ provider: 'linkedin' })] }, 'boards.0.provider'],
      [
        'a URL as a tenant',
        { boards: [board({ tenant: 'https://boards.greenhouse.io/acme' })] },
        'boards.0.tenant',
      ],
      ['a tenant with a path', { boards: [board({ tenant: 'acme/../admin' })] }, 'boards.0.tenant'],
      ['Lever without a region', { boards: [board({ provider: 'lever', region: null })] }, 'boards.0.region'],
      ['a region on Greenhouse', { boards: [board({ region: 'eu' })] }, 'boards.0.region'],
      ['an unknown region', { boards: [board({ provider: 'lever', region: 'apac' })] }, 'boards.0.region'],
      [
        'a refresh interval under an hour',
        { boards: [board({ refreshIntervalSeconds: 60 })] },
        'boards.0.refreshIntervalSeconds',
      ],
      ['the same board twice', { boards: [board(), board({ tenant: 'ExampleCorp' })] }, 'boards.1.tenant'],
      ['an unknown key', { boards: [{ ...board(), isFixture: true }] }, 'boards.0'],
      ['a name of a built-in test board', { boards: [board({ tenant: 'acmenetworks' })] }, 'boards.0.tenant'],
      ['an empty company name', { boards: [board({ companyName: '  ' })] }, 'boards.0.companyName'],
      ['a file that is a list', [board()], ''],
      ['a file without boards', { _comment: 'nothing' }, 'boards'],
      // One good entry does not get in when another one is bad.
      [
        'a good entry beside a bad one',
        { boards: [board({ tenant: 'goodcorp' }), board({ tenant: 'bad corp' })] },
        'boards.1.tenant',
      ],
    ];
    for (const [label, file, where] of cases) {
      const issues = await issuesOf(syncBoards(ctx, file));
      expect(
        issues.map((issue) => issue.path),
        label,
      ).toContain(where);
    }
    expect(await ctx.db.select().from(sourceBoards)).toEqual(before);
    expect(await boardRow('greenhouse', 'goodcorp')).toBeUndefined();
  });
});

describe('grants', () => {
  const target = { provider: 'sample_employer', tenant: 'other-demo', capability: 'submit' };
  const by = { grantedBy: 'ops-lead', evidenceRef: 'fixtures/src/sample-employer/README.md' };

  it('records, lists and revokes a grant of this environment', async () => {
    expect((await listGrants(ctx)).map((grant) => `${grant.tenant}:${grant.capability}`).sort()).toEqual([
      'acme-demo:discover',
      'acme-demo:readQuestions',
      'acme-demo:reconcile',
      'acme-demo:submit',
    ]);

    const expiresAt = new Date('2027-01-31T00:00:00.000Z');
    const grant = await addGrant(ctx, {
      ...target,
      ...by,
      expiresAt,
      scope: { maxPerRun: 3, note: 'pilot' },
    });
    expect(grant).toMatchObject({
      provider: 'sample_employer',
      tenant: 'other-demo',
      capability: 'submit',
      environment: 'test',
      isFixture: true,
      grantedBy: 'ops-lead',
      scope: { maxPerRun: 3, maxPerDay: null, note: 'pilot' },
      grantedAt: t.clock.now().toISOString(),
      expiresAt: '2027-01-31T00:00:00.000Z',
      revokedAt: null,
    });
    // The policy reads exactly this row.
    const facts = await loadPolicyFacts(ctx.db, ctx, { provider: 'sample_employer', tenant: 'other-demo' });
    expect(facts.grants).toEqual([
      expect.objectContaining({ id: grant.id, capability: 'submit', revokedAt: null, isFixture: true }),
    ]);

    // One live grant per target: the second one is refused until the first is revoked.
    await expect(addGrant(ctx, { ...target, ...by })).rejects.toMatchObject({ code: 'conflict' });
    expect(await listGrants(ctx, { tenant: 'other-demo' })).toEqual([grant]);

    t.clock.advance(60_000);
    const revoked = await revokeGrant(ctx, { ...target, revokedBy: 'ops-lead' });
    expect(revoked).toMatchObject({ id: grant.id, revokedAt: t.clock.now().toISOString() });
    expect(await listGrants(ctx, { tenant: 'other-demo' })).toEqual([]);
    expect(await listGrants(ctx, { tenant: 'other-demo', includeRevoked: true })).toEqual([revoked]);
    await expect(revokeGrant(ctx, target)).rejects.toMatchObject({ code: 'not_found' });

    // After a revocation a new grant may be recorded; the old row stays as history.
    const renewed = await addGrant(ctx, { ...target, ...by });
    expect(renewed.id).not.toBe(grant.id);
    expect(await listGrants(ctx, { tenant: 'other-demo', includeRevoked: true })).toHaveLength(2);
    await revokeGrant(ctx, target);

    const audit = await ctx.db.select().from(auditEvents).where(like(auditEvents.type, 'ops.grant_%'));
    expect(audit.map((row) => row.type).sort()).toEqual([
      'ops.grant_added',
      'ops.grant_added',
      'ops.grant_revoked',
      'ops.grant_revoked',
    ]);
  });

  it('refuses grants that make no sense', async () => {
    const cases: [string, Parameters<typeof addGrant>[1], string][] = [
      ['an unknown provider', { ...target, ...by, provider: 'linkedin' }, 'provider'],
      ['the manual provider', { ...target, ...by, provider: 'manual' }, 'provider'],
      ['an unknown capability', { ...target, ...by, capability: 'scrape' }, 'capability'],
      ['no tenant', { ...target, ...by, tenant: '  ' }, 'tenant'],
      ['no evidence', { ...target, ...by, evidenceRef: '' }, 'evidenceRef'],
      ['nobody recording it', { ...target, ...by, grantedBy: ' ' }, 'grantedBy'],
      [
        'an expiry in the past',
        { ...target, ...by, expiresAt: new Date('2026-01-01T00:00:00Z') },
        'expiresAt',
      ],
      ['a limit of zero', { ...target, ...by, scope: { maxPerRun: 0 } }, 'scope'],
      ['the sample employer as a real integration', { ...target, ...by, isFixture: false }, 'isFixture'],
    ];
    for (const [label, input, where] of cases) {
      const issues = await issuesOf(addGrant(ctx, input));
      expect(
        issues.map((issue) => issue.path),
        label,
      ).toEqual([where]);
    }
    await expect(revokeGrant(ctx, { ...target, capability: 'scrape' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await expect(listGrants(ctx, { provider: 'linkedin' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(await listGrants(ctx, { tenant: 'other-demo' })).toEqual([]);
  });

  it('production refuses fixture grants and the sample employer, and keeps environments apart', async () => {
    await expect(addGrant(production, { ...target, ...by })).rejects.toMatchObject({
      code: 'feature_disabled',
    });
    await expect(
      addGrant(production, {
        provider: 'greenhouse',
        tenant: 'realco',
        capability: 'discover',
        ...by,
        isFixture: true,
      }),
    ).rejects.toMatchObject({ code: 'feature_disabled' });
    const fixtureRows = await ctx.db
      .select()
      .from(providerGrants)
      .where(eq(providerGrants.environment, 'production'));
    expect(fixtureRows).toEqual([]);

    // A real (non-fixture) grant can be recorded in production; it means nothing anywhere else.
    const real = await addGrant(production, {
      provider: 'greenhouse',
      tenant: 'realco',
      capability: 'submit',
      grantedBy: 'ops-lead',
      evidenceRef: 'OPS-77',
    });
    expect(real).toMatchObject({ environment: 'production', isFixture: false });
    expect((await listGrants(production)).map((grant) => grant.id)).toEqual([real.id]);
    expect(await listGrants(ctx, { tenant: 'realco' })).toEqual([]);
    expect(await listGrants(ctx, { tenant: 'realco', allEnvironments: true })).toEqual([real]);
    // The seeded fixture grants belong to the test environment: production does not see them as its own.
    await expect(
      revokeGrant(production, { provider: 'sample_employer', tenant: 'acme-demo', capability: 'submit' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    // And the bundled adapter cannot submit to Greenhouse whatever was granted.
    expect(
      await checkCapability(production, production.db, {
        provider: 'greenhouse',
        tenant: 'realco',
        capability: 'submit',
      }),
    ).toMatchObject({ allowed: false });
    await revokeGrant(production, { provider: 'greenhouse', tenant: 'realco', capability: 'submit' });
  });
});

describe('kill switches', () => {
  it('engages and releases the global and a provider switch, visible to the policy at once', async () => {
    const engaged = await setKillSwitch(ctx, {
      scope: 'global',
      engaged: true,
      reason: 'INC-42 duplicate submissions suspected',
      updatedBy: 'on-call',
    });
    expect(engaged).toEqual({
      scope: 'global',
      engaged: true,
      reason: 'INC-42 duplicate submissions suspected',
      updatedBy: 'on-call',
      updatedAt: t.clock.now().toISOString(),
    });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch).toEqual({ global: true, providers: [] });
    const [user] = await ctx.db.select({ id: users.id }).from(users).limit(1);
    expect((await getPolicy(ctx, user!.id)).killSwitch.global).toBe(true);
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'kill_switch_engaged' });

    await setKillSwitch(ctx, { scope: 'provider:lever', engaged: true, updatedBy: 'on-call' });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch).toEqual({ global: true, providers: ['lever'] });

    // Repeating a call is harmless; releasing keeps the row.
    await setKillSwitch(ctx, { scope: 'global', engaged: false, updatedBy: 'on-call' });
    await setKillSwitch(ctx, { scope: 'global', engaged: false, updatedBy: 'on-call' });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch).toEqual({ global: false, providers: ['lever'] });
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: true });
    expect(
      await checkCapability(ctx, ctx.db, {
        provider: 'lever',
        tenant: 'globexsystems',
        capability: 'discover',
      }),
    ).toMatchObject({ allowed: false, reason: 'kill_switch_engaged' });

    await setKillSwitch(ctx, { scope: 'provider:lever', engaged: false, updatedBy: 'on-call' });
    expect(await listKillSwitches(ctx)).toEqual([
      expect.objectContaining({ scope: 'global', engaged: false, reason: '' }),
      expect.objectContaining({ scope: 'provider:lever', engaged: false }),
    ]);
  });

  it('refuses an unknown switch or an anonymous change', async () => {
    for (const scope of ['everything', 'provider:linkedin', 'provider:', 'GLOBAL', '']) {
      await expect(setKillSwitch(ctx, { scope, engaged: true, updatedBy: 'on-call' })).rejects.toMatchObject({
        code: 'validation_failed',
      });
    }
    await expect(
      setKillSwitch(ctx, { scope: 'global', engaged: true, updatedBy: ' ' }),
    ).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch.global).toBe(false);
  });
});

describe('demo seed', () => {
  it('is safe to repeat and refuses in production', async () => {
    const first = await seedDemoData(ctx);
    const second = await seedDemoData(ctx);
    expect(second).toEqual(first);
    expect(first).toEqual(t.seeded);
    expect(Object.keys(first.users).sort()).toEqual(['demo-candidate-1', 'demo-candidate-2']);

    const usersBefore = await ctx.db.select({ id: users.id }).from(users);
    await expect(seedDemoData(production)).rejects.toMatchObject({ code: 'feature_disabled' });
    expect(await ctx.db.select({ id: users.id }).from(users)).toEqual(usersBefore);
  });
});

describe('CLI', () => {
  it('registers every operator command', () => {
    const names = CLI_COMMANDS.map((command) => command.name);
    expect(names).toEqual([
      'migrate',
      'seed',
      'boards:sync',
      'grants:add',
      'grants:revoke',
      'grants:list',
      'kill-switch:set',
    ]);
  });

  it('seed: reports what it did; production is refused with a readable message', async () => {
    const ok = await cliWith(ctx)(['seed']);
    expect(ok).toMatchObject({ code: 0, err: '' });
    expect(ok.out).toBe('Seeded 2 demo accounts and 6 boards.');
    const refused = await cliWith(production)(['seed']);
    expect(refused.code).toBe(1);
    expect(refused.err).toBe('Demo data cannot be seeded in production. (feature_disabled)');
    expect((await cliWith(ctx)(['seed', 'extra'])).code).toBe(2);
  });

  it('boards:sync: reads the file, reports counts, and explains a refused file', async () => {
    const cli = cliWith(ctx);
    const good = path.join(tmp, 'boards.json');
    await writeFile(good, JSON.stringify({ boards: [board({ tenant: 'clicorp' })] }));
    const synced = await cli(['boards:sync', good, '--by', 'ops-lead']);
    expect(synced).toMatchObject({ code: 0, err: '' });
    expect(synced.out).toContain('Boards synced: 1 listed (1 enabled), 1 created');
    expect(await boardRow('greenhouse', 'clicorp')).toMatchObject({ enabled: true });

    // The path can come from OPERATOR_BOARDS_FILE (config) instead of the command line.
    const configured = cliWith(withConfig(ctx, { features: { operatorBoardsFile: good } }));
    expect((await configured(['boards:sync'])).out).toContain('1 unchanged');
    const none = await cli(['boards:sync']);
    expect(none.code).toBe(2);
    expect(none.err).toContain('OPERATOR_BOARDS_FILE');

    const bad = path.join(tmp, 'bad.json');
    await writeFile(
      bad,
      JSON.stringify({
        boards: [board({ tenant: 'clicorp', allowedUse: { confirmedAt: null, note: 'x' } })],
      }),
    );
    const refused = await cli(['boards:sync', bad]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('The boards file is not valid. (validation_failed)');
    expect(refused.err).toContain(
      'boards.0.allowedUse.confirmedAt: A board without a confirmation date must stay disabled.',
    );

    const broken = path.join(tmp, 'broken.json');
    await writeFile(broken, '{ "boards": [');
    expect(await cli(['boards:sync', broken])).toMatchObject({
      code: 1,
      err: 'The boards file is not valid JSON.',
    });
    const missing = await cli(['boards:sync', path.join(tmp, 'nope.json')]);
    expect(missing).toMatchObject({ code: 1, err: 'The boards file could not be read (ENOENT).' });
    // Nothing above changed the board that was synced first.
    expect(await boardRow('greenhouse', 'clicorp')).toMatchObject({ enabled: true });
  });

  it('grants:add, grants:list, grants:revoke', async () => {
    const cli = cliWith(ctx);
    const targetArgs = ['--provider', 'sample_employer', '--tenant', 'cli-demo', '--capability', 'reconcile'];
    const added = await cli([
      'grants:add',
      ...targetArgs,
      '--evidence',
      'TICKET-1',
      '--by=ops-lead',
      '--expires',
      '2027-03-01',
      '--max-per-day',
      '7',
    ]);
    expect(added).toMatchObject({ code: 0, err: '' });
    expect(added.out).toContain(
      'Grant recorded: sample_employer/cli-demo reconcile in test (fixture), expires 2027-03-01T00:00:00.000Z.',
    );

    const listed = await cli(['grants:list', '--tenant', 'cli-demo']);
    expect(listed.code).toBe(0);
    expect(listed.out.split('\n')).toEqual([
      'environment\tprovider\ttenant\tcapability\tstate\tfixture\texpires\tgranted by\tevidence',
      'test\tsample_employer\tcli-demo\treconcile\tlive\tyes\t2027-03-01T00:00:00.000Z\tops-lead\tTICKET-1',
    ]);
    const [row] = await ctx.db.select().from(providerGrants).where(eq(providerGrants.tenant, 'cli-demo'));
    expect(row?.scope).toEqual({ maxPerRun: null, maxPerDay: 7, note: null });

    // Usage mistakes exit 2 and change nothing; refusals of the service exit 1 with its message.
    expect((await cli(['grants:add', ...targetArgs, '--by', 'ops-lead'])).err).toBe(
      '--evidence is required.',
    );
    expect((await cli(['grants:add', ...targetArgs, '--by', 'ops-lead'])).code).toBe(2);
    const typo = await cli([
      'grants:add',
      ...targetArgs,
      '--evidence',
      'T',
      '--by',
      'x',
      '--tenent',
      's3cr3t',
    ]);
    expect(typo.code).toBe(2);
    expect(typo.err).not.toContain('s3cr3t');
    expect(
      (await cli(['grants:add', ...targetArgs, '--evidence', 'T', '--by', 'x', '--expires', 'tomorrow']))
        .code,
    ).toBe(2);
    const duplicate = await cli(['grants:add', ...targetArgs, '--evidence', 'TICKET-2', '--by', 'ops-lead']);
    expect(duplicate.code).toBe(1);
    expect(duplicate.err).toContain('(conflict)');
    const unknown = await cli([
      'grants:add',
      '--provider',
      'linkedin',
      '--tenant',
      'x',
      '--capability',
      'submit',
      '--evidence',
      'T',
      '--by',
      'x',
    ]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('provider: Unknown provider.');
    const inProduction = await cliWith(production)([
      'grants:add',
      ...targetArgs,
      '--evidence',
      'T',
      '--by',
      'x',
    ]);
    expect(inProduction).toMatchObject({
      code: 1,
      err: 'Fixture grants cannot be recorded in production. (feature_disabled)',
    });

    const revoked = await cli(['grants:revoke', ...targetArgs], { JAA_OPERATOR: 'on-call' });
    expect(revoked).toMatchObject({ code: 0, err: '' });
    expect(revoked.out).toContain('Grant revoked: sample_employer/cli-demo reconcile in test.');
    const again = await cli(['grants:revoke', ...targetArgs]);
    expect(again.code).toBe(1);
    expect(again.err).toContain('(not_found)');
    expect((await cli(['grants:list', '--tenant', 'cli-demo'])).out).toBe('No grants.');
    expect((await cli(['grants:list', '--tenant', 'cli-demo', '--include-revoked'])).out).toContain(
      '\trevoked\t',
    );
    // Who did it is on record: the flag, or JAA_OPERATOR as the shell's default.
    const audit = await ctx.db.select().from(auditEvents).where(eq(auditEvents.type, 'ops.grant_revoked'));
    expect(audit.map((row) => row.meta['by'])).toContain('on-call');
  });

  it('kill-switch:set', async () => {
    const cli = cliWith(ctx);
    const on = await cli(['kill-switch:set', 'global', 'on', '--reason', 'INC-7', '--by', 'on-call']);
    expect(on).toMatchObject({ code: 0, err: '', out: 'Kill switch global is ON (engaged).' });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch.global).toBe(true);
    expect((await listKillSwitches(ctx)).find((row) => row.scope === 'global')).toMatchObject({
      reason: 'INC-7',
      updatedBy: 'on-call',
    });
    const off = await cli(['kill-switch:set', 'global', 'off']);
    expect(off).toMatchObject({ code: 0, out: 'Kill switch global is off (released).' });
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch.global).toBe(false);

    expect((await cli(['kill-switch:set', 'provider:greenhouse', 'on'])).code).toBe(0);
    expect((await cli(['kill-switch:set', 'provider:greenhouse', 'off'])).code).toBe(0);

    expect((await cli(['kill-switch:set', 'global'])).code).toBe(2);
    expect((await cli(['kill-switch:set', 'global', 'maybe'])).code).toBe(2);
    const unknown = await cli(['kill-switch:set', 'provider:linkedin', 'on']);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('(validation_failed)');
    expect((await loadPolicyFacts(ctx.db, ctx)).killSwitch).toEqual({ global: false, providers: [] });
  });

  it('runs from the environment against a real database directory: migrate, seed, grants, kill switch', async () => {
    const dataDir = path.join(tmp, 'pgdata');
    const env = { ...TEST_ENV, DATABASE_URL: `pglite://${dataDir.replaceAll('\\', '/')}` };
    const run = async (argv: string[]) => {
      const io = capture(env);
      const code = await runCli(argv, io);
      return { code, out: io.lines.join('\n'), err: io.errors.join('\n') };
    };
    expect(await run(['migrate'])).toMatchObject({ code: 0, err: '' });
    expect(await run(['seed'])).toMatchObject({ code: 0, out: 'Seeded 2 demo accounts and 6 boards.' });
    // Each command opens the database anew: what the seed wrote is what the next command reads.
    const listed = await run(['grants:list']);
    expect(listed.code, listed.err).toBe(0);
    expect(listed.out.split('\n')).toHaveLength(5);
    expect(listed.out).toContain('test\tsample_employer\tacme-demo\tsubmit\tlive\tyes\tnever');
    expect(await run(['kill-switch:set', 'global', 'on', '--reason', 'smoke'])).toMatchObject({ code: 0 });
    const help = await run(['--help']);
    expect(help.out).toContain('grants:list');
    // A usage mistake is caught before any database is opened.
    expect((await run(['grants:add', '--provider', 'nope'])).code).toBe(2);
  }, 180_000);
});
