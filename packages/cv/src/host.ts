// Host side of the isolated parser: a fresh Node process per file with an EMPTY environment, a V8
// heap cap, an RSS watchdog, a kill timer and Node's permission model (no file system outside its own
// code, no child processes, no native add-ons), talking JSON over stdin/stdout.
// This module imports no parser: the process that calls it never loads pdf.js, yauzl or saxes.
import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FailureDetail } from './errors';
import { ParseFailure, tooLarge } from './errors';
import type { CvLimits } from './limits';
import { DEFAULT_LIMITS, DEFAULT_MAX_LINES } from './limits';
import { toOutcome } from './outcome';
import type { ChildRequest } from './protocol';
import { readChildResponse, RSS_MARKER, STARTUP_MARKER } from './protocol';
import type { ExtractedDocument, ParseOutcome } from './types';

export interface IsolationOptions {
  limits?: CvLimits;
  /** Wall-clock budget for the whole child, enforced with SIGKILL (default 15 s). */
  timeoutMs?: number;
  /** --max-old-space-size of the child in MiB (default 192). */
  maxOldSpaceMb?: number;
  /** RSS watchdog inside the child in MiB, 0 = off (default 300; legitimate files peak at 85-140). */
  maxRssMb?: number;
  /** Cap on the child's stdout in bytes (default 16 MiB). */
  maxOutputBytes?: number;
  /**
   * Extra node flags for the child. When they contain `--permission` the caller has taken over the
   * permission model and the default flags of `sandbox` are not added.
   */
  execArgv?: readonly string[];
  /** Absolute path of the child entry. Default: see `defaultChildEntry`. */
  entry?: string;
  /**
   * Start the child under Node's permission model with the flags of `childPermissionFlags(entry)`
   * (default true): it can read its own code and the node_modules trees above it, and nothing else;
   * it cannot write files, start processes or load native add-ons. `false` starts it without.
   */
  sandbox?: boolean;
}

export const DEFAULT_ISOLATION = {
  timeoutMs: 15_000,
  maxOldSpaceMb: 192,
  maxRssMb: 300,
  maxOutputBytes: 16 * 1024 * 1024,
} as const;

export interface IsolatedRun {
  document: ExtractedDocument;
  /** Process start to response, measured inside the child. */
  childMs: number;
  /** spawn() to exit, measured by the host. */
  totalMs: number;
  /** Peak resident set of the child. */
  childPeakRssBytes: number;
}

export type ParserUnavailableReason =
  /** The child entry file does not exist (a bundle without its cv-child.mjs). */
  | 'entry_missing'
  /** The operating system did not start the process (EAGAIN, ENOMEM, EACCES ...). */
  | 'spawn_failed'
  /** The process started but could not load the parser (a missing or unreadable dependency). */
  | 'startup_failed'
  /** `checkChildEntry` only: the child ran but did not return the text of the built-in test file. */
  | 'self_check_failed';

/**
 * The parser could not run at all. This is a fault of the installation or of the machine, never of
 * the file, so it is NOT a ParseFailure and never becomes a ParseOutcome: `runIsolated` and
 * `parseCvIsolated` reject with it. A job runner should let the job fail and retry, and alert.
 */
export class ParserUnavailableError extends Error {
  override name = 'ParserUnavailableError';
  readonly reason: ParserUnavailableReason;
  /** Codes and counts only, as in ParseFailure. */
  readonly detail: FailureDetail;
  constructor(reason: ParserUnavailableReason, message: string, detail: FailureDetail = {}) {
    super(message);
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * Where the child entry is:
 *  - from source (dev, Vitest: this module is `host.ts`): `child.ts` next to it, run by Node's own
 *    type stripping, without a loader;
 *  - bundled (this module was inlined into some `*.mjs`): a file named `cv-child.mjs` in the SAME
 *    directory as the bundle that contains this code, built from `src/child.ts` as its own entry.
 */
export function defaultChildEntry(): string {
  const self = fileURLToPath(import.meta.url);
  if (/[\\/]host\.ts$/.test(self)) {
    // Node refuses to strip types below node_modules, so a workspace symlink is resolved first.
    return realpathSync(fileURLToPath(new URL('./child.ts', import.meta.url)));
  }
  return fileURLToPath(new URL('./cv-child.mjs', import.meta.url));
}

const PARSER_PACKAGES = ['pdfjs-dist/package.json', 'yauzl', 'saxes'] as const;

/**
 * Node flags that confine the child with the permission model (`--permission`):
 *  - file system: read access to the directory of the entry (the bundle or the source files), to
 *    every `node_modules` directory above it (where Node looks packages up) and to the node_modules
 *    tree the parser packages really live in; no other read, and no write anywhere;
 *  - `--allow-worker` for the RSS watchdog thread;
 *  - nothing else: no child processes, no native add-ons, no WASI, no inspector.
 * So code that got control of the child cannot read the worker's files, `/proc/<pid>/environ` of its
 * parent, or anything else on the machine.
 *
 * NOT covered: the network. The Node 24 line has no network permission, so a compromised child could
 * still open sockets. It holds no credentials (empty environment, no readable files), but outbound
 * traffic of the worker container has to be limited outside this process if that matters.
 */
export function childPermissionFlags(entry: string): string[] {
  const readable = new Set<string>();
  const allow = (directory: string): void => {
    readable.add(join(directory, '*'));
  };
  let real = entry;
  try {
    real = realpathSync(entry);
  } catch {
    // a missing entry is reported by the caller
  }
  for (const start of new Set([dirname(entry), dirname(real)])) {
    allow(start);
    for (let directory = start; ;) {
      allow(join(directory, 'node_modules'));
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  // A package manager may keep the real files outside the directories above (a store behind links).
  try {
    const resolver = createRequire(real);
    for (const name of PARSER_PACKAGES) {
      try {
        const parts = realpathSync(resolver.resolve(name)).split(sep);
        const at = parts.indexOf('node_modules');
        if (at > 0) allow(parts.slice(0, at + 1).join(sep));
      } catch {
        // not resolvable from here: the child reports it as a start-up failure
      }
    }
  } catch {
    // no resolver for this path
  }
  return ['--permission', ...[...readable].map((path) => `--allow-fs-read=${path}`), '--allow-worker'];
}

const OWN_PERMISSION_FLAG = /^--(?:experimental-)?permission$/;
/** What Node prints when it cannot even load the entry and its static imports (exit code 1, no response). */
const BROKEN_STARTUP =
  /ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|ERR_ACCESS_DENIED|ERR_UNKNOWN_FILE_EXTENSION|ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/;

/**
 * Runs one file through a fresh child. Rejects with a ParseFailure for every refusal of the file and
 * every fault of the parser while it worked on the file, and with a ParserUnavailableError when the
 * parser could not be started at all.
 */
export function runIsolated(bytes: Uint8Array, options: IsolationOptions = {}): Promise<IsolatedRun> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ISOLATION.timeoutMs;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_ISOLATION.maxOutputBytes;
  const maxLines = Math.max(
    limits.pdf.maxLines ?? DEFAULT_MAX_LINES,
    limits.docx.maxLines ?? DEFAULT_MAX_LINES,
  );
  const started = performance.now();

  return new Promise<IsolatedRun>((resolve, reject) => {
    if (bytes.byteLength > limits.maxFileBytes) {
      reject(tooLarge('file_size', `File has ${bytes.byteLength} bytes, limit is ${limits.maxFileBytes}`));
      return;
    }
    let entry: string;
    try {
      entry = options.entry ?? defaultChildEntry();
    } catch {
      reject(new ParserUnavailableError('entry_missing', 'Parser entry was not found'));
      return;
    }
    if (!existsSync(entry)) {
      reject(new ParserUnavailableError('entry_missing', 'Parser entry was not found'));
      return;
    }
    const extraFlags = options.execArgv ?? [];
    const sandboxed = (options.sandbox ?? true) && !extraFlags.some((flag) => OWN_PERMISSION_FLAG.test(flag));
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${options.maxOldSpaceMb ?? DEFAULT_ISOLATION.maxOldSpaceMb}`,
        '--disallow-code-generation-from-strings', // neither pdf.js nor yauzl/saxes need eval
        ...(sandboxed ? childPermissionFlags(entry) : []),
        ...extraFlags,
        entry,
      ],
      {
        // Nothing is inherited: no database or storage credentials, no NODE_OPTIONS, no proxy settings.
        env: {},
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const output: Buffer[] = [];
    let outputBytes = 0;
    let stderrTail = '';
    let failure: ParseFailure | undefined;
    let settled = false;
    const kill = (reason: ParseFailure): void => {
      failure ??= reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(
      () => kill(new ParseFailure('timeout', `Parser did not finish within ${timeoutMs} ms`)),
      timeoutMs,
    );

    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        kill(tooLarge('output', `Parser output exceeds ${maxOutputBytes} bytes`));
      } else output.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      // The process never ran (EAGAIN, ENOMEM, EACCES ...): the machine's problem, not the file's.
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(
        new ParserUnavailableError('spawn_failed', 'Parser process could not be started', {
          errno: typeof error.code === 'string' ? error.code.slice(0, 40) : null,
        }),
      );
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const totalMs = performance.now() - started;
      if (failure) {
        reject(failure);
        return;
      }
      if (stderrTail.includes(RSS_MARKER)) {
        reject(tooLarge('memory', 'Parser exceeded its memory budget', { reason: 'rss' }));
        return;
      }
      if (stderrTail.includes(STARTUP_MARKER)) {
        const cause = new RegExp(`${STARTUP_MARKER} ([A-Z_]{1,60})`).exec(stderrTail)?.[1] ?? null;
        reject(
          new ParserUnavailableError('startup_failed', 'Parser could not load its dependencies', {
            exitCode: code,
            cause,
          }),
        );
        return;
      }
      const response = readChildResponse(Buffer.concat(output).toString('utf8'), maxLines);
      if (response === null) {
        // No usable response: V8 heap exhaustion (abort), a native crash, an external kill, or garbage.
        if (/heap out of memory|Allocation failed/i.test(stderrTail)) {
          reject(tooLarge('memory', 'Parser ran out of heap memory', { reason: 'heap' }));
        } else if (code === 1 && outputBytes === 0 && BROKEN_STARTUP.test(stderrTail)) {
          // Node gave up before the child's own code ran: the entry or one of its imports is broken.
          reject(
            new ParserUnavailableError('startup_failed', 'Parser entry could not be loaded', {
              exitCode: code,
            }),
          );
        } else {
          reject(
            new ParseFailure('internal', 'Parser exited without a valid response', {
              exitCode: code,
              signal,
              outputBytes,
            }),
          );
        }
        return;
      }
      if (!response.ok) {
        const { code: failureCode, message, detail } = response.error;
        reject(
          new ParseFailure(failureCode, message, {
            ...detail,
            childPeakRssBytes: response.peakRssBytes,
            childMs: Math.round(response.ms),
          }),
        );
        return;
      }
      resolve({
        document: response.result,
        childMs: response.ms,
        totalMs,
        childPeakRssBytes: response.peakRssBytes,
      });
    });

    const header: ChildRequest = {
      v: 1,
      size: bytes.byteLength,
      limits,
      maxRssBytes: (options.maxRssMb ?? DEFAULT_ISOLATION.maxRssMb) * 1024 * 1024,
    };
    // EPIPE when the child dies early; the close handler reports what happened.
    child.stdin.on('error', () => undefined);
    child.stdin.write(JSON.stringify(header) + '\n');
    child.stdin.end(bytes);
  });
}

/**
 * Parses one CV in a fresh, isolated child process and reports what happened as data. It never
 * throws for anything the file does or for a parser that fails while reading it. It rejects with a
 * ParserUnavailableError when the parser could not be started (missing entry, failed spawn, missing
 * dependency): that is not an outcome of the file, and the caller should fail and retry its job.
 * Run one at a time on a small host.
 */
export async function parseCvIsolated(
  bytes: Uint8Array,
  options: IsolationOptions = {},
): Promise<ParseOutcome> {
  try {
    return { status: 'ok', document: (await runIsolated(bytes, options)).document };
  } catch (error) {
    if (error instanceof ParseFailure) return toOutcome(error);
    throw error;
  }
}

const SELF_CHECK_TEXT = 'Parser self-check: this line must come back from the isolated child.';

/** A one-page PDF with one line of text, written out with a correct cross-reference table. */
function selfCheckPdf(): Uint8Array {
  const content = `BT /F1 12 Tf 72 720 Td (${SELF_CHECK_TEXT}) Tj ET`;
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let file = '%PDF-1.4\n';
  const offsets: number[] = [];
  bodies.forEach((body, index) => {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = file.length;
  file +=
    `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, 'latin1'));
}

/**
 * Proves that the isolated parser works on this installation: starts the child exactly as
 * `parseCvIsolated` does (same entry, same flags) and has it read a built-in one-line PDF. That
 * covers the entry file, the permission flags, and the import of pdf.js, yauzl and saxes.
 *
 * Call it once when the worker boots and refuse to start (or report not ready) when it rejects: a
 * deploy that broke the child is then an error at start-up and not a queue of "unreadable" CVs.
 * Rejects with a ParserUnavailableError; resolves with the entry that was used and the time it took.
 */
export async function checkChildEntry(
  options: Omit<IsolationOptions, 'limits'> = {},
): Promise<{ entry: string; ms: number }> {
  let entry: string;
  try {
    entry = options.entry ?? defaultChildEntry();
  } catch {
    throw new ParserUnavailableError('entry_missing', 'Parser entry was not found');
  }
  try {
    const run = await runIsolated(selfCheckPdf(), { ...options, entry });
    if (!run.document.lines.some((line) => line.text.includes(SELF_CHECK_TEXT))) {
      throw new ParserUnavailableError('self_check_failed', 'Parser did not return the self-check text');
    }
    return { entry, ms: Math.round(run.totalMs) };
  } catch (error) {
    if (error instanceof ParseFailure) {
      throw new ParserUnavailableError('self_check_failed', 'Parser failed on the self-check file', {
        code: error.code,
      });
    }
    throw error;
  }
}
