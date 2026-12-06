// Parser child process. One request per process.
//   stdin : one JSON header line, "\n", then exactly header.size raw bytes of the file
//   stdout: exactly one JSON document followed by "\n"
//   stderr: diagnostics only; never parsed by the host, except for the RSS marker
// Exit code 0 means "a response was written" (a document or a ParseFailure); anything else is a crash.
//
// This file and everything it imports must stay runnable by plain `node child.ts`: erasable syntax
// only, relative imports with an explicit ".ts", and nothing but types from other workspace packages.
import { writeSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import { ParseFailure, tooLarge } from './errors.ts';
import { RSS_MARKER } from './protocol.ts';
import type { ChildRequest, ChildResponse } from './protocol.ts';

// Nothing but the response may reach stdout, whatever a dependency decides to log.
console.log = console.info = console.debug = console.error;

/**
 * --max-old-space-size only bounds the V8 heap. Buffers (inflated streams, decoded data) live outside
 * it, and pdf.js yields with microtasks only, so a timer on the main thread would starve. A tiny
 * worker thread has its own event loop: it watches the resident set and ends the whole process.
 */
function startRssWatchdog(limitBytes: number): void {
  const source = `
    const { workerData } = require('node:worker_threads');
    const { writeSync } = require('node:fs');
    setInterval(() => {
      if (process.memoryUsage.rss() > workerData.limit) {
        try { writeSync(2, workerData.marker + '\\n'); } catch {}
        process.kill(process.pid, 'SIGKILL');
      }
    }, 20);`;
  // execArgv: [] -> the watchdog must not inherit loader flags of the child.
  const worker = new Worker(source, {
    eval: true,
    execArgv: [],
    workerData: { limit: limitBytes, marker: RSS_MARKER },
  });
  worker.unref();
}

async function readStdin(maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > maxBytes) throw tooLarge('file_size', `Request exceeds ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/** Peak resident set of this process (ru_maxrss is in kilobytes). */
const peakRss = (): number => process.resourceUsage().maxRSS * 1024;

function respond(response: ChildResponse, exitCode: number): void {
  // Write, then exit from the callback: stdout is an asynchronous pipe on Windows.
  process.stdout.write(JSON.stringify(response) + '\n', () => process.exit(exitCode));
}

function fail(error: unknown): void {
  const ms = performance.now();
  if (error instanceof ParseFailure) {
    const { code, message, detail } = error;
    respond({ ok: false, ms, peakRssBytes: peakRss(), error: { code, message, detail } }, 0);
    return;
  }
  try {
    // The error class only: a message could quote text of the file.
    writeSync(2, `parser child crashed: ${error instanceof Error ? error.name : typeof error}\n`);
  } catch {
    // stderr is gone; the exit code still tells the host
  }
  respond(
    {
      ok: false,
      ms,
      peakRssBytes: peakRss(),
      error: { code: 'internal', message: 'Parser crashed', detail: {} },
    },
    70,
  );
}

process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

const HARD_REQUEST_CAP = 64 * 1024 * 1024;

function readRequest(input: Buffer): { request: ChildRequest; payload: Buffer } {
  const newline = input.indexOf(0x0a);
  if (newline < 0) throw new ParseFailure('internal', 'Malformed request: no header line');
  let request: ChildRequest;
  try {
    request = JSON.parse(input.subarray(0, newline).toString('utf8')) as ChildRequest;
  } catch {
    throw new ParseFailure('internal', 'Malformed request: header is not JSON');
  }
  const payload = input.subarray(newline + 1);
  if (
    request?.v !== 1 ||
    payload.length !== request.size ||
    typeof request.limits?.maxFileBytes !== 'number'
  ) {
    throw new ParseFailure('internal', 'Malformed request: header does not match the payload');
  }
  return { request, payload };
}

try {
  const { request, payload } = readRequest(await readStdin(HARD_REQUEST_CAP));
  if (request.maxRssBytes > 0) startRssWatchdog(request.maxRssBytes);
  // The parsers are imported only now: a malformed request never reaches pdf.js, yauzl or saxes.
  const { parseCv } = await import('./parse.ts');
  const result = await parseCv(payload, request.limits);
  respond({ ok: true, ms: performance.now(), peakRssBytes: peakRss(), result }, 0);
} catch (error) {
  fail(error);
}
