import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const TEST_FILES = ['**/*.test.ts', '**/*.test.tsx', '**/test/**', '**/testing/**', '**/testing.ts'];

const NODE_BUILTINS = [
  'node:*',
  ...['assert', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'http', 'https', 'net', 'os', 'path'],
  ...['stream', 'url', 'util', 'worker_threads', 'zlib'],
];

/**
 * The dependency rules of the architecture, enforced: `forbidden` lists the @jaa packages a package
 * must never import from its source files (tests may additionally use @jaa/fixtures where listed).
 */
const ARCHITECTURE = [
  {
    dir: 'packages/contracts',
    isomorphic: true,
    forbidden: [
      'domain',
      'platform',
      'db',
      'providers',
      'cv',
      'core',
      'api',
      'worker',
      'fixtures',
      'extension',
    ],
  },
  {
    dir: 'packages/domain',
    isomorphic: true,
    forbidden: ['platform', 'db', 'providers', 'cv', 'core', 'api', 'worker', 'fixtures', 'extension'],
  },
  {
    dir: 'packages/platform',
    forbidden: ['domain', 'db', 'providers', 'cv', 'core', 'api', 'worker', 'fixtures', 'extension'],
  },
  {
    dir: 'packages/db',
    forbidden: ['domain', 'platform', 'providers', 'cv', 'core', 'api', 'worker', 'fixtures', 'extension'],
  },
  { dir: 'packages/providers', forbidden: ['db', 'cv', 'core', 'api', 'worker', 'fixtures', 'extension'] },
  {
    dir: 'packages/cv',
    forbidden: ['platform', 'db', 'providers', 'core', 'api', 'worker', 'fixtures', 'extension'],
  },
  { dir: 'packages/core', forbidden: ['api', 'worker', 'fixtures', 'extension'] },
  { dir: 'apps/api', forbidden: ['worker', 'fixtures', 'extension'] },
  { dir: 'apps/worker', forbidden: ['api', 'fixtures', 'extension'] },
  { dir: 'fixtures', forbidden: ['platform', 'db', 'providers', 'cv', 'core', 'api', 'worker', 'extension'] },
];

const architectureRules = ARCHITECTURE.map(({ dir, forbidden, isomorphic }) => ({
  files: [`${dir}/src/**/*.{ts,tsx}`],
  ignores: TEST_FILES,
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: forbidden.flatMap((name) => [`@jaa/${name}`, `@jaa/${name}/*`]),
            message: 'This import breaks the package dependency rules (see docs/architecture.md).',
          },
          ...(isomorphic
            ? [{ group: NODE_BUILTINS, message: 'This package must stay isomorphic: no Node.js built-ins.' }]
            : []),
        ],
      },
    ],
  },
}));

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/coverage/',
    '**/release/',
    '**/playwright-report/',
    '**/test-results/',
    'packages/db/migrations/',
    '.data/',
    '.tmp/',
  ]),

  js.configs.recommended,
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  // Plain JavaScript in this repository is Node tooling (this file, scripts/*.mjs).
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },

  // TypeScript, type-aware.
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
      '@typescript-eslint/require-await': 'off',
    },
  },

  // Server-side source: no console (use the injected logger), no wall clock (use the injected Clock).
  {
    files: ['packages/*/src/**/*.ts', 'apps/{api,worker}/src/**/*.ts'],
    ignores: [...TEST_FILES, '**/cli.ts', '**/cli/**', '**/main.ts', 'packages/cv/src/child.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['packages/{domain,core,providers,db,cv}/src/**/*.ts', 'apps/{api,worker}/src/**/*.ts'],
    ignores: TEST_FILES,
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Use the injected Clock (ctx.clock.now()) instead of new Date().',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Use the injected Clock (ctx.clock.now()) instead of Date.now().',
        },
      ],
    },
  },

  ...architectureRules,

  // Chrome extension UI: React rules, accessibility, and a strict import surface so the production
  // bundle never contains Zod, server code, or fixture identifiers.
  {
    files: ['apps/extension/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, jsxA11y.flatConfigs.recommended],
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@jaa/contracts',
              allowTypeImports: true,
              message:
                'Import types only from @jaa/contracts; runtime values come from @jaa/contracts/enums or @jaa/contracts/route-meta.',
            },
            { name: 'zod', message: 'The extension must not bundle Zod.' },
          ],
          patterns: [
            {
              group: ['platform', 'db', 'providers', 'cv', 'core', 'api', 'worker', 'fixtures'].flatMap(
                (name) => [`@jaa/${name}`, `@jaa/${name}/*`],
              ),
              message: 'Server packages must never be imported by the extension.',
            },
          ],
        },
      ],
    },
  },

  // Tests may be looser about unknown shapes.
  {
    files: [...TEST_FILES, 'e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
);
