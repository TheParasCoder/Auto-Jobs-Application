// Operational endpoints (30-api section 5): liveness, readiness and build information.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { API_VERSION, ReadinessSchema, routes } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { defaultMigrationsFolder } from '@jaa/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { registerRoute } from '../http/route';
import type { RouteSecurity } from '../http/types';

export const HEALTH_PATH = '/healthz';
export const READY_PATH = '/readyz';

/** A dependency that does not answer within this time counts as unreachable. */
const PROBE_TIMEOUT_MS = 3_000;
/** A key that never exists: `head` answering "not found" proves the bucket is reachable. */
const STORAGE_PROBE_KEY = 'health/readiness-probe';

function operational(routeId: string): RouteSecurity {
  return { routeId, auth: 'none', limit: null, responds: 'json', sameOriginForm: false };
}

async function probe(check: () => Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([check().catch(() => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many migrations this build ships, read once from the journal next to the SQL files. */
async function expectedMigrationCount(): Promise<number | null> {
  try {
    const journal: unknown = JSON.parse(
      await readFile(path.join(defaultMigrationsFolder(), 'meta', '_journal.json'), 'utf8'),
    );
    const entries = (journal as { entries?: unknown }).entries;
    return Array.isArray(entries) ? entries.length : null;
  } catch {
    return null;
  }
}

export function registerHealthRoutes(app: FastifyInstance, ctx: AppContext, build: string): void {
  let expected: Promise<number | null> | undefined;
  // Applied migrations are never un-applied: once the check has passed it is not repeated.
  let migrated = false;

  async function migrationsApplied(): Promise<boolean> {
    if (migrated) return true;
    expected ??= expectedMigrationCount();
    const wanted = (await expected) ?? 1;
    const result = await ctx.db.execute<{ applied: number }>(
      sql`select count(*)::int as applied from drizzle.__drizzle_migrations`,
    );
    migrated = (result.rows[0]?.applied ?? 0) >= wanted;
    return migrated;
  }

  app.get(HEALTH_PATH, { config: { jaa: operational('healthz') } }, async () => ({ status: 'ok' }));

  // The deploy script treats a release as healthy only when this answers 200 AND names its commit.
  app.get(READY_PATH, { config: { jaa: operational('readyz') } }, async (_request, reply) => {
    const [database, storage] = await Promise.all([
      probe(async () => {
        await ctx.db.execute(sql`select 1`);
        return true;
      }),
      probe(async () => {
        await ctx.storage.head(STORAGE_PROBE_KEY);
        return true;
      }),
    ]);
    const migrations = database ? await probe(migrationsApplied) : false;
    const ready = database && storage && migrations;
    const body = ReadinessSchema.parse({
      status: ready ? 'ok' : 'unavailable',
      checks: { database, storage, migrations },
    });
    return reply.code(ready ? 200 : 503).send({ ...body, build, env: ctx.config.env });
  });

  registerRoute(app, ctx, routes.meta, () => ({ apiVersion: API_VERSION, build, env: ctx.config.env }));
}
