// One command per target: vite build -> artifact verification -> deterministic zip.
//   tsx scripts/build.ts production local-test
//   tsx scripts/build.ts production --release          (refuses the placeholder API origin)
//   tsx scripts/build.ts local-test --out-root <dir>   (dist/<target> and release/ are created under <dir>)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { resolveTarget, type ResolvedTarget } from './targets';
import { verifyArtifact } from './verify-artifact';
import { zipDirectory, type ZipResult } from './zip';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

// vite.config.ts and the scripts follow the repository rule of extensionless relative imports, so the
// config is loaded through Vite's bundling loader; its advice about the native loader does not apply.
process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ??= 'true';

export interface BuildOutput {
  target: ResolvedTarget;
  dir: string;
  zip: ZipResult;
}

export async function buildTarget(targetName: string, outRoot: string = PACKAGE_ROOT): Promise<BuildOutput> {
  const target = resolveTarget(targetName);
  for (const warning of target.warnings) {
    console.warn(`\n${'!'.repeat(100)}\nWARNING: ${warning}\n${'!'.repeat(100)}\n`);
  }
  const dir = path.resolve(outRoot, 'dist', target.target);
  // The mode selects the target inside vite.config.ts.
  await build({
    root: PACKAGE_ROOT,
    configFile: path.join(PACKAGE_ROOT, 'vite.config.ts'),
    mode: target.target,
    logLevel: 'warn',
    build: { outDir: dir, emptyOutDir: true },
  });

  const verdict = verifyArtifact(dir, target);
  if (!verdict.ok) {
    throw new Error(
      `${target.target}: the built package breaks ${verdict.problems.length} rule(s):\n` +
        verdict.problems.map((problem) => `  x ${problem}`).join('\n'),
    );
  }
  const zip = zipDirectory(
    dir,
    path.resolve(outRoot, 'release', `job-application-assistant-${target.target}-${target.version}.zip`),
  );
  console.log(
    `${target.target}: ${zip.files.length} files verified -> ${path.relative(process.cwd(), zip.outFile)} ` +
      `(${zip.bytes} bytes, sha256 ${zip.sha256})`,
  );
  return { target, dir, zip };
}

async function main(argv: string[]): Promise<void> {
  const targets: string[] = [];
  let outRoot = PACKAGE_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--release') process.env.JAA_RELEASE_STRICT = '1';
    else if (arg === '--self-hosted') process.env.JAA_SELF_HOSTED = '1';
    else if (arg === '--out-root') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--out-root needs a directory');
      outRoot = path.resolve(value);
      index += 1;
    } else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else targets.push(arg);
  }
  if (targets.length === 0) targets.push('production');
  // Fail on a bad target or origin before any build starts.
  for (const name of targets) resolveTarget(name);
  for (const name of targets) await buildTarget(name, outRoot);
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
