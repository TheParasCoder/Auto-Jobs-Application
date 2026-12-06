// @ts-check
// Production bundles of the worker:  node scripts/build.mjs
//   -> apps/worker/dist/main.mjs       the job runner       (node apps/worker/dist/main.mjs)
//   -> apps/worker/dist/cv-child.mjs   the CV parser child process (packages/cv/src/child.ts). The parser
//      host inlined into main.mjs starts the file named cv-child.mjs that sits NEXT TO the bundle, so the
//      two outputs must stay in the same directory.
// Workspace packages (@jaa/*, TypeScript source) are inlined; everything from node_modules stays
// external and must therefore be a dependency of THIS package. The image installs the dependencies of
// @jaa/api, which must stay a superset of these.
import { readFile, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const WORKSPACE_SCOPE = '@jaa/';
// The development and test database engine. It is only ever loaded through a dynamic import on the
// pglite:// path, and the runtime image does not contain it: production always talks to PostgreSQL.
const OPTIONAL_EXTERNALS = new Set(['@electric-sql/pglite']);
const packageDir = fileURLToPath(new URL('..', import.meta.url));

/** @type {import('esbuild').Plugin} */
const externalizeDependencies = {
  name: 'externalize-dependencies',
  setup(pluginBuild) {
    // Bare specifiers ("fastify", "node:http") are external unless they are workspace packages.
    // (`packages: 'external'` would also leave @jaa/* imports in the output, which cannot run.)
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point') return null;
      if (args.path.startsWith(WORKSPACE_SCOPE)) return null; // resolved normally => bundled
      if (args.path.startsWith('#')) return null; // package.json "imports"
      if (path.isAbsolute(args.path)) return null; // "C:\..." on Windows
      return { path: args.path, external: true };
    });
  },
};

await rm(path.join(packageDir, 'dist'), { recursive: true, force: true });

const result = await build({
  absWorkingDir: packageDir,
  entryPoints: { main: 'src/main.ts', 'cv-child': '../../packages/cv/src/child.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  splitting: false,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  plugins: [externalizeDependencies],
  sourcemap: 'linked',
  sourcesContent: false,
  legalComments: 'none',
  metafile: true,
  logLevel: 'info',
});

// Guard: pnpm does not expose a workspace package's dependencies to the app, so an external import
// resolves at run time only if this package declares it.
const manifest = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
const declared = new Set(Object.keys(manifest.dependencies ?? {}));
/** @type {Set<string>} */
const externals = new Set();
/** @type {Set<string>} */
const problems = new Set();
for (const output of Object.values(result.metafile.outputs)) {
  for (const imported of output.imports) {
    if (!imported.external || isBuiltin(imported.path)) continue;
    const name = /^(?:@[^/]+\/)?[^/]+/.exec(imported.path)?.[0] ?? imported.path;
    externals.add(name);
    if (OPTIONAL_EXTERNALS.has(name)) {
      if (imported.kind !== 'dynamic-import') {
        problems.add(`${name} must only be loaded with a dynamic import (it is absent in production)`);
      }
    } else if (!declared.has(name)) {
      problems.add(`add "${name}" to "dependencies" of ${manifest.name}`);
    }
  }
}
if (problems.size > 0) {
  for (const problem of problems) console.error(`build guard: ${problem}`);
  process.exit(1);
}
console.log(`external packages: ${[...externals].sort().join(', ') || '(none)'}`);
