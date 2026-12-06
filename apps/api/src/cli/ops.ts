// The operator commands: seed, boards:sync, grants:add, grants:revoke, grants:list, kill-switch:set.
// Each one parses its arguments and calls one @jaa/core ops service; the rules live there.
import { readFile, stat } from 'node:fs/promises';

import { addGrant, listGrants, revokeGrant, seedDemoData, setKillSwitch, syncBoards } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { isAppError } from '@jaa/platform';

import { optionalDate, optionalInteger, parseArgs, requireValue, usageError } from './args';
import { CliError, withAppContext } from './context';
import type { CliCommand, CliIo } from './types';

/** How a command gets its AppContext. Tests pass one that hands out an existing context. */
export type ContextRunner = <T>(io: CliIo, action: (ctx: AppContext) => Promise<T>) => Promise<T>;

/** The operator boards file is a short hand-written list: anything larger is a mistake. */
const MAX_BOARDS_FILE_BYTES = 1024 * 1024;

/** Recorded with every change ("who did this"). `--by` wins; JAA_OPERATOR sets a default per shell. */
function operatorName(io: CliIo, flag: string | undefined): string {
  const name = (flag ?? io.env['JAA_OPERATOR'] ?? '').trim();
  return name === '' ? 'cli' : name;
}

/**
 * Runs the action and turns a service refusal into an operator-readable failure: the service's own
 * message (written to be shown) plus the field problems it listed. Anything else stays unexpected.
 */
async function operatorAction<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!isAppError(error) || error.code === 'internal_error') throw error;
    const issues = (error.details as { issues?: unknown } | undefined)?.issues;
    const lines: string[] = [];
    if (Array.isArray(issues)) {
      for (const issue of issues.slice(0, 50) as { path?: unknown; message?: unknown }[]) {
        if (typeof issue.message !== 'string') continue;
        lines.push(
          typeof issue.path === 'string' && issue.path !== ''
            ? `  ${issue.path}: ${issue.message}`
            : `  ${issue.message}`,
        );
      }
    }
    throw new CliError([`${error.message} (${error.code})`, ...lines].join('\n'));
  }
}

async function readBoardsFile(path: string): Promise<unknown> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_BOARDS_FILE_BYTES) {
      throw new CliError('The boards file is not a regular file of a sensible size (1 MiB at most).');
    }
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof CliError) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    throw new CliError(`The boards file could not be read (${typeof code === 'string' ? code : 'error'}).`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CliError('The boards file is not valid JSON.');
  }
}

const GRANT_TARGET_FLAGS = ['provider', 'tenant', 'capability'] as const;

export function createOpsCommands(run: ContextRunner = withAppContext): CliCommand[] {
  const seed: CliCommand = {
    name: 'seed',
    summary: 'Seed demo accounts, boards and grants (refuses in production; safe to repeat).',
    async run(args, io) {
      parseArgs(args, {});
      const result = await run(io, (ctx) => operatorAction(() => seedDemoData(ctx)));
      io.out(
        `Seeded ${String(Object.keys(result.users).length)} demo accounts and ${String(Object.keys(result.boards).length)} boards.`,
      );
      return 0;
    },
  };

  const boardsSync: CliCommand = {
    name: 'boards:sync',
    summary: 'Load the operator board list (OPERATOR_BOARDS_FILE) into source_boards.',
    usage: '[<file>] [--by <operator>]',
    async run(args, io) {
      const parsed = parseArgs(args, { values: ['by'], positionals: { min: 0, max: 1 } });
      const result = await run(io, async (ctx) => {
        const path = parsed.positionals[0] ?? ctx.config.features.operatorBoardsFile;
        if (path === null) {
          throw usageError('No boards file: pass a path or set OPERATOR_BOARDS_FILE.');
        }
        const file = await readBoardsFile(path);
        return operatorAction(() =>
          syncBoards(ctx, file, { updatedBy: operatorName(io, parsed.values['by']) }),
        );
      });
      io.out(
        `Boards synced: ${String(result.total)} listed (${String(result.enabled)} enabled), ` +
          `${String(result.created)} created, ${String(result.updated)} updated, ` +
          `${String(result.unchanged)} unchanged, ${String(result.disabled)} no longer listed and disabled.`,
      );
      return 0;
    },
  };

  const grantsAdd: CliCommand = {
    name: 'grants:add',
    summary: 'Record a provider grant for one tenant (in this environment).',
    usage:
      '--provider <id> --tenant <tenant> --capability <capability> --evidence <reference> --by <operator> ' +
      '[--expires <iso date>] [--max-per-run <n>] [--max-per-day <n>] [--note <text>] [--fixture]',
    async run(args, io) {
      const parsed = parseArgs(args, {
        values: [...GRANT_TARGET_FLAGS, 'evidence', 'by', 'expires', 'max-per-run', 'max-per-day', 'note'],
        switches: ['fixture'],
      });
      const expiresAt = optionalDate(parsed, 'expires');
      const maxPerRun = optionalInteger(parsed, 'max-per-run');
      const maxPerDay = optionalInteger(parsed, 'max-per-day');
      const note = parsed.values['note'];
      const input = {
        provider: requireValue(parsed, 'provider'),
        tenant: requireValue(parsed, 'tenant'),
        capability: requireValue(parsed, 'capability'),
        evidenceRef: requireValue(parsed, 'evidence'),
        grantedBy: requireValue(parsed, 'by'),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        scope: {
          ...(maxPerRun === undefined ? {} : { maxPerRun }),
          ...(maxPerDay === undefined ? {} : { maxPerDay }),
          ...(note === undefined ? {} : { note }),
        },
        ...(parsed.switches.has('fixture') ? { isFixture: true } : {}),
      };
      const grant = await run(io, (ctx) => operatorAction(() => addGrant(ctx, input)));
      io.out(
        `Grant recorded: ${grant.provider}/${grant.tenant} ${grant.capability} in ${grant.environment}` +
          `${grant.isFixture ? ' (fixture)' : ''}, expires ${grant.expiresAt ?? 'never'}. Id ${grant.id}.`,
      );
      return 0;
    },
  };

  const grantsRevoke: CliCommand = {
    name: 'grants:revoke',
    summary: 'Revoke a provider grant (takes effect at once).',
    usage: '--provider <id> --tenant <tenant> --capability <capability> [--by <operator>]',
    async run(args, io) {
      const parsed = parseArgs(args, { values: [...GRANT_TARGET_FLAGS, 'by'] });
      const input = {
        provider: requireValue(parsed, 'provider'),
        tenant: requireValue(parsed, 'tenant'),
        capability: requireValue(parsed, 'capability'),
        revokedBy: operatorName(io, parsed.values['by']),
      };
      const grant = await run(io, (ctx) => operatorAction(() => revokeGrant(ctx, input)));
      io.out(
        `Grant revoked: ${grant.provider}/${grant.tenant} ${grant.capability} in ${grant.environment}. Id ${grant.id}.`,
      );
      return 0;
    },
  };

  const grantsList: CliCommand = {
    name: 'grants:list',
    summary: 'List provider grants of this environment.',
    usage: '[--provider <id>] [--tenant <tenant>] [--include-revoked] [--all-environments]',
    async run(args, io) {
      const parsed = parseArgs(args, {
        values: ['provider', 'tenant'],
        switches: ['include-revoked', 'all-environments'],
      });
      const provider = parsed.values['provider'];
      const tenant = parsed.values['tenant'];
      const { grants, now } = await run(io, (ctx) =>
        operatorAction(async () => ({
          grants: await listGrants(ctx, {
            ...(provider === undefined ? {} : { provider }),
            ...(tenant === undefined ? {} : { tenant }),
            includeRevoked: parsed.switches.has('include-revoked'),
            allEnvironments: parsed.switches.has('all-environments'),
          }),
          now: ctx.clock.now(),
        })),
      );
      if (grants.length === 0) {
        io.out('No grants.');
        return 0;
      }
      io.out('environment\tprovider\ttenant\tcapability\tstate\tfixture\texpires\tgranted by\tevidence');
      for (const grant of grants) {
        const state =
          grant.revokedAt !== null
            ? 'revoked'
            : grant.expiresAt !== null && new Date(grant.expiresAt).getTime() <= now.getTime()
              ? 'expired'
              : 'live';
        io.out(
          [
            grant.environment,
            grant.provider,
            grant.tenant,
            grant.capability,
            state,
            grant.isFixture ? 'yes' : 'no',
            grant.expiresAt ?? 'never',
            grant.grantedBy,
            grant.evidenceRef,
          ].join('\t'),
        );
      }
      return 0;
    },
  };

  const killSwitchSet: CliCommand = {
    name: 'kill-switch:set',
    summary: 'Engage or release a kill switch (no restart needed).',
    usage: '<global|provider:<id>> <on|off> [--reason <text>] [--by <operator>]',
    async run(args, io) {
      const parsed = parseArgs(args, { values: ['reason', 'by'], positionals: { min: 2, max: 2 } });
      const [scope = '', state = ''] = parsed.positionals;
      if (state !== 'on' && state !== 'off') throw usageError('Say on or off.');
      const reason = parsed.values['reason'];
      const input = {
        scope,
        engaged: state === 'on',
        updatedBy: operatorName(io, parsed.values['by']),
        ...(reason === undefined ? {} : { reason }),
      };
      const result = await run(io, (ctx) => operatorAction(() => setKillSwitch(ctx, input)));
      io.out(`Kill switch ${result.scope} is ${result.engaged ? 'ON (engaged)' : 'off (released)'}.`);
      return 0;
    },
  };

  return [seed, boardsSync, grantsAdd, grantsRevoke, grantsList, killSwitchSet];
}
