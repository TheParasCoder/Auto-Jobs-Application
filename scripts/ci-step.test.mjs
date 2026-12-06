// Run with: node --test scripts/ci-step.test.mjs   (plain Node test runner; not part of Vitest)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  buildCommandLine,
  createTail,
  escapeData,
  escapeProperty,
  formatAnnotation,
  parseArgs,
  quoteArg,
  stripAnsi,
} from './ci-step.mjs';

const SCRIPT = fileURLToPath(new URL('./ci-step.mjs', import.meta.url));

/**
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function run(args, env = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** @param {string} stdout */
function annotations(stdout) {
  return stdout.split('\n').filter((line) => line.startsWith('::error '));
}

test('escapeData encodes percent, carriage return and newline', () => {
  assert.equal(escapeData('50% done\r\nnext'), '50%25 done%0D%0Anext');
});

test('escapeProperty also encodes colon and comma', () => {
  assert.equal(escapeProperty('lint: a, b'), 'lint%3A a%2C b');
});

test('stripAnsi removes colour sequences', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m plain'), 'red plain');
});

test('quoteArg leaves simple words alone and quotes the rest', () => {
  assert.equal(quoteArg('pnpm'), 'pnpm');
  assert.equal(quoteArg('--filter=@jaa/api'), '--filter=@jaa/api');
  assert.equal(quoteArg('two words', 'linux'), "'two words'");
  assert.equal(quoteArg("it's", 'linux'), "'it'\\''s'");
  assert.equal(quoteArg('two words', 'win32'), '"two words"');
  assert.equal(quoteArg('', 'linux'), "''");
});

test('buildCommandLine passes a single argument through as a shell command line', () => {
  assert.equal(buildCommandLine(['pnpm a && pnpm b'], 'linux'), 'pnpm a && pnpm b');
  assert.equal(buildCommandLine(['echo', 'a b'], 'linux'), "echo 'a b'");
});

test('createTail keeps only the last lines, including an unterminated one', () => {
  const tail = createTail(3);
  tail.write('1\n2\n3\n4\nfi');
  tail.write('ve');
  assert.deepEqual(tail.lines(), ['3', '4', 'five']);
});

test('formatAnnotation produces one line', () => {
  const line = formatAnnotation('unit tests', ['', 'a 100%', 'b'], 1);
  assert.equal(line, '::error title=unit tests::a 100%25%0Ab');
  assert.equal(line.includes('\n'), false);
});

test('formatAnnotation explains a silent failure', () => {
  assert.match(formatAnnotation('quiet', [], 9), /^::error title=quiet::"quiet" failed with exit code 9/);
});

test('parseArgs requires a name, the separator and a command', () => {
  assert.deepEqual(parseArgs(['n', '--', 'cmd', 'arg']), { name: 'n', command: ['cmd', 'arg'] });
  assert.equal(parseArgs(['n', 'cmd']), undefined);
  assert.equal(parseArgs(['n', '--']), undefined);
  assert.equal(parseArgs(['--', 'cmd']), undefined);
});

test('a passing command streams its output, prints no annotation and exits 0', () => {
  const result = run([
    'ok step',
    '--',
    process.execPath,
    '-e',
    'console.log("hello out"); console.error("hello err")',
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /hello out/);
  assert.match(result.stderr, /hello err/);
  assert.deepEqual(annotations(result.stdout), []);
});

test('a failing command keeps its exit code and prints exactly one encoded annotation', () => {
  const code = 'console.log("line 1"); console.error("50% broken"); process.exit(3)';
  const result = run(['lint: api', '--', process.execPath, '-e', code]);
  assert.equal(result.status, 3);
  const found = annotations(result.stdout);
  assert.equal(found.length, 1);
  const [annotation] = found;
  assert.ok(annotation);
  assert.match(annotation, /^::error title=lint%3A api::/);
  assert.match(annotation, /line 1/);
  assert.match(annotation, /50%25 broken/);
  assert.match(annotation, /%0A/);
  // The original output is still streamed untouched.
  assert.match(result.stdout, /^line 1$/m);
  assert.match(result.stderr, /50% broken/);
});

test('the annotation holds only the last lines of a long output', () => {
  const code = 'for (let i = 1; i <= 200; i++) console.log("row-" + i); process.exit(1)';
  const result = run(['long', '--', process.execPath, '-e', code]);
  assert.equal(result.status, 1);
  const [annotation] = annotations(result.stdout);
  assert.ok(annotation);
  const rows = annotation.replace(/^::error title=long::/, '').split('%0A');
  assert.equal(rows.length, 80);
  assert.equal(rows[0], 'row-121');
  assert.equal(rows.at(-1), 'row-200');
});

test('CI_STEP_TAIL_LINES changes the number of lines', () => {
  const code = 'for (let i = 1; i <= 20; i++) console.log("row-" + i); process.exit(1)';
  const result = run(['short', '--', process.execPath, '-e', code], { CI_STEP_TAIL_LINES: '5' });
  const [annotation] = annotations(result.stdout);
  assert.ok(annotation);
  assert.equal(annotation, '::error title=short::row-16%0Arow-17%0Arow-18%0Arow-19%0Arow-20');
});

test('arguments with spaces reach the command as one argument', () => {
  const result = run([
    'args',
    '--',
    process.execPath,
    '-e',
    'console.log(process.argv.length, process.argv[1])',
    'two words',
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^2 two words$/m);
});

test('a single argument is run as a shell command line', () => {
  const node = quoteArg(process.execPath);
  const result = run(['chain', '--', `${node} -e "console.log(1)" && ${node} -e "process.exit(4)"`]);
  assert.equal(result.status, 4);
  assert.equal(annotations(result.stdout).length, 1);
});

test('an unknown command fails with an annotation', () => {
  const result = run(['missing', '--', 'jaa-this-command-does-not-exist', '--version']);
  assert.notEqual(result.status, 0);
  assert.equal(annotations(result.stdout).length, 1);
});

test('wrong usage exits 2 without running anything', () => {
  const result = run(['only-a-name']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage:/);
});
