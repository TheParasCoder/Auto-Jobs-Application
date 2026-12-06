// The backend of the end-to-end run: the lite stack (scripts/lite-stack.ts: PGlite, in-memory storage,
// fixtures server, API and worker in one process) plus one dev sign-in account per test and attempt,
// so that no two tests share server-side state. Started by Playwright's `webServer` from the repository
// root (`tsx e2e/server/stack-server.ts`); development configuration only.
import { createUser } from '@jaa/core/testing';

import { LiteStackError, startLiteStack } from '../../scripts/lite-stack.ts';
import type { LiteStack } from '../../scripts/lite-stack.ts';
import { allE2eAccounts, STACK_READY_LINE } from '../support/env.ts';

const HARD_EXIT_MS = 15_000;

async function main(): Promise<void> {
  let stack: LiteStack;
  try {
    stack = await startLiteStack();
  } catch (error) {
    console.error(
      error instanceof LiteStackError
        ? error.message
        : `The lite stack failed to start: ${error instanceof Error ? error.name : 'unknown'}`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    for (const account of allE2eAccounts()) {
      await createUser(stack.ctx, {
        subject: account.subject,
        email: account.email,
        displayName: account.displayName,
      });
    }
  } catch (error) {
    console.error(`Could not create the e2e accounts: ${error instanceof Error ? error.message : 'unknown'}`);
    await stack.stop();
    process.exitCode = 1;
    return;
  }
  console.log(`${STACK_READY_LINE} (${stack.apiUrl}, fixtures ${stack.fixturesUrl})`);

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), HARD_EXIT_MS).unref();
    // The process ends by itself once every handle is closed (no process.exit() while PGlite closes).
    void stack.stop().finally(() => {
      process.exitCode = 0;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

await main();
