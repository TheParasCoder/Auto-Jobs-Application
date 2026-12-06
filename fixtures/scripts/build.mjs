// @ts-check
// Production bundle of the standalone fixtures server:  node scripts/build.mjs
//   -> fixtures/dist/server.mjs   (src/server/main.ts + workspace packages in ONE ESM file)
// Workspace packages (@jaa/*, TypeScript source) are inlined; everything from node_modules stays external.
import { readFile, rm } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const WORKSPACE_SCOPE = '@jaa/';
const packageDir = fileURLToPath(new URL('..', import.meta.url));

/** @type {import('esbuild').Plugin} */
const externalizeDependencies = {
  name: 'externalize-dependencies',
  setup(pluginBuild) {
    // Bare specifiers ("jose", "node:http") are external unless they are workspace packages.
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
  entryPoints: { server: 'src/server/main.ts' },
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

// Guard: an external import resolves at run time only if this package itself depends on it, and the
// runtime image installs only what deploy/Dockerfile lists for the fixtures server (EXTRA_EXTERNALS).
const manifest = JSON.parse(await readFile(path.join(packageDir, 'package.json'), 'utf8'));
const declared = new Set(Object.keys(manifest.dependencies ?? {}));
const externals = new Set();
for (const output of Object.values(result.metafile.outputs)) {
  for (const imported of output.imports) {
    if (!imported.external || isBuiltin(imported.path)) continue;
    externals.add(/^(?:@[^/]+\/)?[^/]+/.exec(imported.path)?.[0] ?? imported.path);
  }
}
const missing = [...externals].filter((name) => !declared.has(name));
if (missing.length > 0) {
  console.error(`Add to "dependencies" of ${manifest.name}: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`external packages: ${[...externals].sort().join(', ') || '(none)'}`);
