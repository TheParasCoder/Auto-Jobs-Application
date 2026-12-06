import { CLI_COMMANDS } from './commands';
import { CliError } from './context';
import { EXIT_USAGE } from './types';
import type { CliCommand, CliIo } from './types';

const HELP_FLAGS: ReadonlySet<string> = new Set(['--help', '-h', 'help']);

export function renderHelp(commands: readonly CliCommand[] = CLI_COMMANDS): string {
  const width = Math.max(...commands.map((command) => command.name.length));
  return [
    'Usage: cli <command> [options]',
    '',
    'Commands:',
    ...commands.flatMap((command) => [
      `  ${command.name.padEnd(width)}  ${command.summary}`,
      ...(command.usage === undefined ? [] : [`  ${' '.repeat(width)}    ${command.name} ${command.usage}`]),
    ]),
    '',
    'Configuration is read from the environment (see .env.example).',
  ].join('\n');
}

/** Runs one command and returns the exit code. Never throws. */
export async function runCli(
  argv: readonly string[],
  io: CliIo,
  commands: readonly CliCommand[] = CLI_COMMANDS,
): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || HELP_FLAGS.has(name)) {
    io.out(renderHelp(commands));
    return name === undefined ? EXIT_USAGE : 0;
  }
  const command = commands.find((candidate) => candidate.name === name);
  if (command === undefined) {
    io.err(`Unknown command: ${name.slice(0, 60)}`);
    io.err(renderHelp(commands));
    return EXIT_USAGE;
  }
  if (args.some((arg) => arg === '--help' || arg === '-h')) {
    io.out(
      `${command.summary}\nUsage: cli ${command.name}${command.usage === undefined ? '' : ` ${command.usage}`}`,
    );
    return 0;
  }
  try {
    return await command.run(args, io);
  } catch (error) {
    if (error instanceof CliError) {
      io.err(error.message);
      return error.exitCode;
    }
    // An unexpected failure: the message may quote data, so only its kind is printed.
    const code = (error as { code?: unknown } | null)?.code;
    const kind = typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown error';
    io.err(`${command.name} failed: ${kind}`);
    return 1;
  }
}
