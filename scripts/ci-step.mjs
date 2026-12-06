#!/usr/bin/env node
// Runs one CI step and makes its failure readable without downloading logs.
//
//   node scripts/ci-step.mjs "<name>" -- <command> [args...]
//
// The command's output is streamed unchanged. When the command fails, ONE GitHub annotation line is
// printed: `::error title=<name>::<last lines of the output>` (newlines as %0A). Annotations of a
// public repository can be read through the public REST API, which is how the maintainers' tooling
// sees why a job failed. The script exits with the command's exit code.
//
// Several arguments after `--` are passed as separate arguments (quoted for the platform shell).
// A single argument is handed to the shell as a whole command line, so `&&` and pipes work:
//   node scripts/ci-step.mjs "two things" -- "pnpm a && pnpm b"
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_TAIL_LINES = 80;
const MAX_LINE_CHARS = 400;
const MAX_MESSAGE_CHARS = 16_000;

/**
 * Escapes annotation data the way the Actions runner expects (workflow commands).
 * @param {string} text
 * @returns {string}
 */
export function escapeData(text) {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

/**
 * Escapes an annotation property value (title).
 * @param {string} text
 * @returns {string}
 */
export function escapeProperty(text) {
  return escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');
}

/**
 * Removes ANSI colour and cursor sequences: annotations are shown as plain text.
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
}

/**
 * Quotes one argument for the platform shell (sh on POSIX, cmd.exe on Windows).
 * @param {string} arg
 * @param {string} [platform]
 * @returns {string}
 */
export function quoteArg(arg, platform = process.platform) {
  if (arg !== '' && /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(arg)) {
    return arg;
  }
  if (platform === 'win32') {
    return `"${arg.replaceAll('"', '\\"')}"`;
  }
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

/**
 * One argument is a complete shell command line; several are quoted and joined.
 * @param {readonly string[]} args
 * @param {string} [platform]
 * @returns {string}
 */
export function buildCommandLine(args, platform = process.platform) {
  const [only] = args;
  if (args.length === 1 && only !== undefined) {
    return only;
  }
  return args.map((arg) => quoteArg(arg, platform)).join(' ');
}

/**
 * Keeps the last `limit` lines of everything written to it.
 * @param {number} limit
 * @returns {{ write(chunk: string): void, lines(): string[] }}
 */
export function createTail(limit) {
  /** @type {string[]} */
  const kept = [];
  let partial = '';
  return {
    write(chunk) {
      const parts = (partial + chunk).split('\n');
      partial = parts.pop() ?? '';
      for (const part of parts) {
        kept.push(part.replace(/\r$/, ''));
        if (kept.length > limit) {
          kept.shift();
        }
      }
    },
    lines() {
      const all = partial === '' ? [...kept] : [...kept, partial];
      return all.slice(-limit);
    },
  };
}

/**
 * The single annotation line for a failed step.
 * @param {string} name
 * @param {readonly string[]} tailLines
 * @param {number} exitCode
 * @returns {string}
 */
export function formatAnnotation(name, tailLines, exitCode) {
  const cleaned = tailLines
    .map((line) => stripAnsi(line).trimEnd())
    .map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} [...]` : line));
  while (cleaned.length > 0 && cleaned[0] === '') {
    cleaned.shift();
  }
  let message = cleaned.join('\n');
  if (message.length > MAX_MESSAGE_CHARS) {
    message = `[...]\n${message.slice(-MAX_MESSAGE_CHARS)}`;
  }
  if (message === '') {
    message = `"${name}" failed with exit code ${exitCode} and printed nothing.`;
  }
  return `::error title=${escapeProperty(name)}::${escapeData(message)}`;
}

/**
 * @param {readonly string[]} argv arguments after the script name
 * @returns {{ name: string, command: string[] } | undefined} undefined when the usage is wrong
 */
export function parseArgs(argv) {
  const [name] = argv;
  if (name === undefined || name === '' || argv[1] !== '--' || argv.length < 3) {
    return undefined;
  }
  return { name, command: argv.slice(2) };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
function tailLimit(env) {
  const value = Number(env.CI_STEP_TAIL_LINES);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_TAIL_LINES;
}

/**
 * Runs the command through the platform shell, streams its output and resolves with its exit code.
 * @param {string} name
 * @param {readonly string[]} command
 * @param {{ env?: NodeJS.ProcessEnv, stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream }} [options]
 * @returns {Promise<number>}
 */
export function runStep(name, command, options = {}) {
  const { env = process.env, stdout = process.stdout, stderr = process.stderr } = options;
  return new Promise((resolve) => {
    const tail = createTail(tailLimit(env));
    let finished = false;
    /** @param {number} code */
    const finish = (code) => {
      if (finished) {
        return;
      }
      finished = true;
      if (code !== 0) {
        stdout.write(`${formatAnnotation(name, tail.lines(), code)}\n`);
      }
      resolve(code);
    };

    const child = spawn(buildCommandLine(command), {
      shell: true,
      stdio: ['inherit', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (/** @type {string} */ chunk) => {
      tail.write(chunk);
      stdout.write(chunk);
    });
    child.stderr.on('data', (/** @type {string} */ chunk) => {
      tail.write(chunk);
      stderr.write(chunk);
    });
    child.on('error', (error) => {
      tail.write(`ci-step: cannot start the command: ${error.message}\n`);
      finish(127);
    });
    child.on('close', (code, signal) => {
      if (signal) {
        tail.write(`ci-step: the command was terminated by ${signal}\n`);
      }
      // A command killed by a signal has no exit code: report a plain failure.
      finish(code ?? 1);
    });
  });
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed) {
    process.stderr.write('usage: node scripts/ci-step.mjs "<name>" -- <command> [args...]\n');
    process.exitCode = 2;
    return;
  }
  // Setting exitCode (instead of calling process.exit) lets the annotation line flush first.
  process.exitCode = await runStep(parsed.name, parsed.command);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
