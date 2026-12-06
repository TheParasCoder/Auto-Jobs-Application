import { createDb, dbErrorInfo, runMigrations } from '@jaa/db';

import { CliError, loadCliConfig } from './context';
import type { CliCommand } from './types';

/**
 * Applies pending migrations to DATABASE_URL. Safe to run from several processes at once (the runner
 * takes an advisory lock) and a no-op when nothing is pending. The deploy script runs it as a one-off
 * container before switching releases: a non-zero exit stops the deploy.
 */
export const migrateCommand: CliCommand = {
  name: 'migrate',
  summary: 'Apply pending database migrations.',
  async run(_args, io) {
    const config = loadCliConfig(io);
    const handle = await createDb(config.database.url, { poolMax: 2, applicationName: 'jaa-migrate' });
    try {
      await runMigrations(handle);
    } catch (error) {
      // SQLSTATE and constraint identify the problem; the driver's message can quote row data.
      const info = dbErrorInfo(error);
      const what =
        info === null ? (error instanceof Error ? error.name : 'unknown error') : `SQLSTATE ${info.code}`;
      throw new CliError(`Migration failed (${what}).`);
    } finally {
      await handle.close();
    }
    io.out(`Migrations applied (${handle.driver}).`);
    return 0;
  },
};
