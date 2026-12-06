// Host side of the isolated parser: a fresh Node process per file with an EMPTY environment, a V8
// heap cap, an RSS watchdog and a kill timer, talking JSON over stdin/stdout.
// This module imports no parser: the process that calls it never loads pdf.js, yauzl or saxes.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ParseFailure, tooLarge } from './errors';
import type { CvLimits } from './limits';
import { DEFAULT_LIMITS } from './limits';
import { toOutcome } from './outcome';
import type { ChildRequest } from './protocol';
import { readChildResponse, RSS_MARKER } from './protocol';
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
  /** Extra node flags for the child, e.g. ['--permission', '--allow-fs-read=/app', '--allow-worker']. */
  execArgv?: readonly string[];
  /** Absolute path of the child entry. Default: see `defaultChildEntry`. */
  entry?: string;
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

/** Runs one file through a fresh child. Rejects with a ParseFailure for every refusal and every fault. */
export function runIsolated(bytes: Uint8Array, options: IsolationOptions = {}): Promise<IsolatedRun> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ISOLATION.timeoutMs;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_ISOLATION.maxOutputBytes;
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
      reject(new ParseFailure('internal', 'Parser entry was not found'));
      return;
    }
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${options.maxOldSpaceMb ?? DEFAULT_ISOLATION.maxOldSpaceMb}`,
        '--disallow-code-generation-from-strings', // neither pdf.js nor yauzl/saxes need eval
        ...(options.execArgv ?? []),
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
    child.on('error', () => {
      clearTimeout(timer);
      reject(new ParseFailure('internal', 'Parser could not be started'));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const totalMs = performance.now() - started;
      if (failure) {
        reject(failure);
        return;
      }
      if (stderrTail.includes(RSS_MARKER)) {
        reject(tooLarge('memory', 'Parser exceeded its memory budget', { reason: 'rss' }));
        return;
      }
      const response = readChildResponse(Buffer.concat(output).toString('utf8'));
      if (response === null) {
        // No usable response: V8 heap exhaustion (abort), a native crash, an external kill, or garbage.
        if (/heap out of memory|Allocation failed/i.test(stderrTail)) {
          reject(tooLarge('memory', 'Parser ran out of heap memory', { reason: 'heap' }));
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
 * throws for anything the file or the child does. Run one at a time on a small host.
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
