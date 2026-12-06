// The command table. To add or implement a command: write it in its own file under src/cli/ (use
// `withAppContext` from ./context to call @jaa/core services) and list it here in place of its
// `notImplemented(...)` entry.
import { migrateCommand } from './migrate';
import { EXIT_NOT_IMPLEMENTED } from './types';
import type { CliCommand } from './types';

function notImplemented(name: string, summary: string, usage?: string): CliCommand {
  return {
    name,
    summary,
    ...(usage === undefined ? {} : { usage }),
    async run(_args, io) {
      io.err(`${name}: not implemented`);
      return EXIT_NOT_IMPLEMENTED;
    },
  };
}

export const CLI_COMMANDS: readonly CliCommand[] = [
  migrateCommand,
  notImplemented('seed', 'Seed demo accounts, boards and grants (refuses in production; safe to repeat).'),
  notImplemented('boards:sync', 'Load the operator board list (OPERATOR_BOARDS_FILE) into source_boards.'),
  notImplemented(
    'grants:add',
    'Record a provider grant for one tenant.',
    '--provider <id> --tenant <tenant> --capability <capability> [--expires <iso date>]',
  ),
  notImplemented(
    'grants:revoke',
    'Revoke a provider grant.',
    '--provider <id> --tenant <tenant> --capability <capability>',
  ),
  notImplemented('kill-switch:set', 'Engage or release a kill switch.', '<global|provider:<id>> <on|off>'),
];
