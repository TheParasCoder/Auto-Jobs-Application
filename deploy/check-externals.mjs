#!/usr/bin/env node
// Image build guard: every package a bundle imports statically must be resolvable from the runtime tree.
//
//   node deploy/check-externals.mjs <runtime root> <bundle> [<bundle>...]
//
// The bundles inline workspace code and keep node_modules packages external. A package that is external
// but not installed in the image would only fail when the container starts, so the image build fails here
// instead. Dynamic imports are only reported: they are how development-only engines (PGlite) stay optional.
import { readFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUILTINS = new Set(builtinModules);

function packageName(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function isBare(specifier) {
  return !(
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('node:') ||
    specifier.startsWith('data:') ||
    specifier.startsWith('file:') ||
    BUILTINS.has(specifier) ||
    BUILTINS.has(packageName(specifier))
  );
}

/** Static imports and re-exports as a bundler prints them: one statement starting at the beginning of a line. */
export function staticImports(source) {
  const found = new Set();
  const patterns = [
    /^import\s+(?:[^'"()]*?\s+from\s+)?["']([^"']+)["']/gm,
    /^export\s+(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+["']([^"']+)["']/gm,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.add(match[1]);
    }
  }
  return [...found].filter(isBare);
}

export function dynamicImports(source) {
  const found = new Set();
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
    found.add(match[1]);
  }
  return [...found].filter(isBare);
}

function installed(specifier, bundleFile) {
  const require = createRequire(pathToFileURL(bundleFile));
  try {
    require.resolve(`${packageName(specifier)}/package.json`);
    return true;
  } catch (error) {
    // The package exists but does not export ./package.json: still installed.
    if (error && typeof error === 'object' && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
      return true;
    }
    return false;
  }
}

function main(argv) {
  const [root, ...bundles] = argv;
  if (!root || bundles.length === 0) {
    process.stderr.write('usage: node deploy/check-externals.mjs <runtime root> <bundle> [<bundle>...]\n');
    return 2;
  }
  let missing = 0;
  for (const relative of bundles) {
    const file = path.resolve(root, relative);
    const source = readFileSync(file, 'utf8');
    const required = staticImports(source);
    for (const specifier of required) {
      if (!installed(specifier, file)) {
        missing += 1;
        process.stderr.write(
          `MISSING  ${relative} imports "${specifier}" but it is not in ${root}/node_modules\n`,
        );
      }
    }
    const optional = dynamicImports(source).filter((specifier) => !installed(specifier, file));
    process.stdout.write(
      `${relative}: ${required.length} external package import(s) checked` +
        (optional.length > 0 ? `; not installed, loaded on demand only: ${optional.join(', ')}` : '') +
        '\n',
    );
  }
  if (missing > 0) {
    process.stderr.write(
      'Add the package to "dependencies" of apps/api/package.json, or to EXTRA_EXTERNALS in deploy/Dockerfile ' +
        'when it has no dependencies of its own.\n',
    );
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exitCode = main(process.argv.slice(2));
}
