// Entry point of the operator CLI. The process always exits when the command is done: the deploy
// script runs commands as one-off containers and waits for them.
import { runCli } from './cli/run';

const code = await runCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
});
process.exit(code);
