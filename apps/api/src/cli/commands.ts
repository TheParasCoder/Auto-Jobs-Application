// The command table. To add a command: write it in its own file under src/cli/ (use `withAppContext`
// from ./context to call @jaa/core services) and list it here.
import { migrateCommand } from './migrate';
import { createOpsCommands } from './ops';
import type { CliCommand } from './types';

export const CLI_COMMANDS: readonly CliCommand[] = [migrateCommand, ...createOpsCommands()];
