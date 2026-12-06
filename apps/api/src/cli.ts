// Entry point of the operator CLI. The process always exits when the command is done: the deploy
// script runs commands as one-off containers and waits for them.
import { runCli } from './cli/run';

/**
 * How long the process may stay alive after the command returned, while handles (a PGlite instance,
 * pool sockets, stdout) finish closing. Calling `process.exit()` while PGlite is still tearing down
 * crashes Node on Windows (libuv assertion `UV_HANDLE_CLOSING` in src\win\async.c), so the exit code
 * is set and the event loop is allowed to drain; this timer only ends a process that something keeps
 * alive by mistake. It is unref'd, so it never delays a clean exit.
 */
const EXIT_GRACE_MS = 10_000;

const code = await runCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
});
process.exitCode = code;
setTimeout(() => process.exit(code), EXIT_GRACE_MS).unref();
