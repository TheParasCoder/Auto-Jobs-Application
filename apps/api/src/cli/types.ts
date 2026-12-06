// The operator CLI (`node apps/api/dist/cli.mjs <command>`, `pnpm --filter @jaa/api cli <command>`).
// Operator actions are commands, not HTTP endpoints (30-api section 5).

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** The environment configuration is read from (the process environment in production). */
  env: Readonly<Record<string, string | undefined>>;
}

export interface CliCommand {
  /** What the operator types, e.g. `grants:add`. */
  name: string;
  /** One line for `--help`. */
  summary: string;
  /** Arguments, shown after the name in `--help`, e.g. `--provider <id> --tenant <tenant>`. */
  usage?: string;
  /** Returns the process exit code: 0 on success. */
  run(args: readonly string[], io: CliIo): Promise<number>;
}

/** Exit code of a command that exists but has no implementation yet. */
export const EXIT_NOT_IMPLEMENTED = 3;
/** Exit code for a mistake on the command line. */
export const EXIT_USAGE = 2;
