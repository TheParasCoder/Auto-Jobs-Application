// Helpers commands share: configuration from the CLI's environment, and a full AppContext for
// commands that call @jaa/core services.
import { createAppContext } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { ConfigError, loadConfig } from '@jaa/platform';
import type { AppConfig } from '@jaa/platform';

import type { CliIo } from './types';

/** Thrown for failures whose message is meant for the operator; anything else prints as a code. */
export class CliError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export function loadCliConfig(io: CliIo): AppConfig {
  try {
    return loadConfig(io.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // Key names and reasons only: values may be secrets.
      const lines = error.problems.map((problem) => `  ${problem.key}: ${problem.reason}`);
      throw new CliError(['Invalid configuration:', ...lines].join('\n'));
    }
    throw error;
  }
}

/** Runs `action` with a full AppContext (database, storage, providers) and closes it afterwards. */
export async function withAppContext<T>(io: CliIo, action: (ctx: AppContext) => Promise<T>): Promise<T> {
  const created = await createAppContext(loadCliConfig(io));
  try {
    return await action(created.ctx);
  } finally {
    await created.close();
  }
}
