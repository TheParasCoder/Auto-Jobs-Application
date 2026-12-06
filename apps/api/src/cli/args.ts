// A small argument reader for the operator commands: `--flag value`, `--flag=value`, boolean flags and
// positionals. Anything a command did not declare is a usage error, so a typo never passes silently.
import { CliError } from './context';
import { EXIT_USAGE } from './types';

export interface ArgSpec {
  /** Flags that take a value, without the dashes: `provider` for `--provider <id>`. */
  values?: readonly string[];
  /** Flags that are on when present: `fixture` for `--fixture`. */
  switches?: readonly string[];
  /** How many positional arguments the command takes. */
  positionals?: { min: number; max: number };
}

export interface ParsedArgs {
  values: Readonly<Record<string, string>>;
  switches: ReadonlySet<string>;
  positionals: readonly string[];
}

export function usageError(message: string): CliError {
  return new CliError(message, EXIT_USAGE);
}

export function parseArgs(args: readonly string[], spec: ArgSpec): ParsedArgs {
  const valueFlags = new Set(spec.values ?? []);
  const switchFlags = new Set(spec.switches ?? []);
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positionals: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = arg.slice(2, equals === -1 ? undefined : equals);
    // The flag name is echoed only when it is one of ours: an unknown one may be a pasted secret.
    if (switchFlags.has(name)) {
      if (equals !== -1) throw usageError(`--${name} takes no value.`);
      switches.add(name);
      continue;
    }
    if (!valueFlags.has(name)) throw usageError('Unknown option. Run the command with --help.');
    if (Object.hasOwn(values, name)) throw usageError(`--${name} was given twice.`);
    let value: string | undefined;
    if (equals === -1) {
      index += 1;
      value = args[index];
    } else {
      value = arg.slice(equals + 1);
    }
    if (value === undefined || value === '') throw usageError(`--${name} needs a value.`);
    values[name] = value;
  }

  const { min, max } = spec.positionals ?? { min: 0, max: 0 };
  if (positionals.length < min || positionals.length > max) {
    throw usageError(
      max === 0
        ? 'This command takes no positional arguments.'
        : 'Wrong number of arguments. Run the command with --help.',
    );
  }
  return { values, switches, positionals };
}

export function requireValue(parsed: ParsedArgs, name: string): string {
  const value = parsed.values[name];
  if (value === undefined) throw usageError(`--${name} is required.`);
  return value;
}

/** A whole number flag, e.g. `--max-per-run 5`. */
export function optionalInteger(parsed: ParsedArgs, name: string): number | undefined {
  const value = parsed.values[name];
  if (value === undefined) return undefined;
  if (!/^\d{1,9}$/.test(value)) throw usageError(`--${name} must be a whole number.`);
  return Number(value);
}

/** An ISO-8601 date or date-time flag (a bare date means midnight UTC). */
export function optionalDate(parsed: ParsedArgs, name: string): Date | undefined {
  const value = parsed.values[name];
  if (value === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    throw usageError(`--${name} must be an ISO-8601 date, e.g. 2027-01-31 or 2027-01-31T12:00:00Z.`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw usageError(`--${name} is not a real date.`);
  return date;
}
