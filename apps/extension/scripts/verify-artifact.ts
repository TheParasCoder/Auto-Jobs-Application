// Static audit of a built extension directory: every hard constraint of the extension spec that can be
// checked without a browser. Used by scripts/build.ts after each build and by the artifact tests.
//   tsx scripts/verify-artifact.ts dist/production production
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readExtensionKey } from './extension-key';
import { contentSecurityPolicy, DESCRIPTION, MINIMUM_CHROME_VERSION, PERMISSIONS } from './manifest';
import { resolveTarget, type ResolvedTarget } from './targets';
import { listFiles } from './zip';

/** The marker every dev-only module carries, so the scan can prove such modules were removed. */
export const DEV_ONLY_MARKER = 'JAA_DEV_ONLY_MARKER';

/** Case-insensitive substrings that must not occur in ANY file of a production package. */
export const PRODUCTION_FORBIDDEN_STRINGS = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '[::1]',
  DEV_ONLY_MARKER,
  '/auth/dev',
  'demo account',
  'sample_employer',
  'sample-employer',
  'acme-demo',
  'example.test',
  // The seeded feed boards of the fixtures package (fixtures/src/feeds/boards.ts). The fixtures
  // package is not a dependency of the extension, so the ids are repeated here;
  // test/forbidden-strings.test.ts reads that file and fails when a board is missing from this list.
  'acmenetworks',
  'globex',
  'initech',
  'umbrella-offline',
] as const;

/**
 * Case-sensitive markers of the schema library. The extension imports types and the two Zod-free
 * runtime modules of the contracts package only; these must not occur in any target's scripts.
 */
export const SCHEMA_LIBRARY_MARKERS = ['ZodError', 'safeParse'] as const;

const MANIFEST_KEYS = [
  'manifest_version',
  'name',
  'description',
  'version',
  'minimum_chrome_version',
  'icons',
  'action',
  'side_panel',
  'background',
  'permissions',
  'host_permissions',
  'content_security_policy',
];

// URLs that legitimately appear inside bundled code as *strings* (never loaded as code).
const ALLOWED_URL_PREFIXES = [
  'http://www.w3.org/', // XML namespace identifiers used by react-dom (SVG, MathML, XLink)
  'https://react.dev/errors/', // React's production error decoder link (text of an Error message)
];

const TEXT_FILE = /\.(js|mjs|html|css|json|svg|txt)$/;
const ALLOWED_FILE = /\.(js|html|css|json|png|svg)$/;

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  files: string[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function verifyArtifact(dir: string, target: ResolvedTarget): VerifyResult {
  const problems: string[] = [];
  const files = listFiles(dir);
  const read = (name: string): string => readFileSync(path.join(dir, name), 'utf8');
  const isProduction = target.target === 'production';
  const apiOrigin = new URL(target.apiOrigin).origin;

  // --- file set -------------------------------------------------------------------------------
  for (const name of files) {
    if (!/^[\x20-\x7e]+$/.test(name) || name.startsWith('_') || name.startsWith('.') || name.includes('/.')) {
      problems.push(`${name}: file name is not allowed in a package`);
    }
    if (name.endsWith('.map')) problems.push(`${name}: source maps must not be packaged`);
    else if (!ALLOWED_FILE.test(name)) problems.push(`${name}: unexpected file type`);
  }

  // --- manifest allowlist ---------------------------------------------------------------------
  if (!files.includes('manifest.json')) {
    return { ok: false, problems: [...problems, 'manifest.json is missing'], files };
  }
  const manifest = JSON.parse(read('manifest.json')) as chrome.runtime.ManifestV3 & Record<string, unknown>;
  const allowedKeys =
    isProduction && process.env.JAA_SELF_HOSTED !== '1' ? MANIFEST_KEYS : [...MANIFEST_KEYS, 'key'];
  for (const key of Object.keys(manifest)) {
    if (!allowedKeys.includes(key)) problems.push(`manifest.json: key "${key}" is not on the allowlist`);
  }
  for (const key of MANIFEST_KEYS) {
    if (!(key in manifest)) problems.push(`manifest.json: key "${key}" is missing`);
  }
  if (manifest.manifest_version !== 3) problems.push('manifest.json: manifest_version must be 3');
  if (manifest.name !== target.name) problems.push('manifest.json: unexpected name');
  if (manifest.description !== DESCRIPTION) problems.push('manifest.json: unexpected description');
  if (manifest.version !== target.version) problems.push('manifest.json: unexpected version');
  if (manifest.minimum_chrome_version !== MINIMUM_CHROME_VERSION) {
    problems.push(`manifest.json: minimum_chrome_version must be ${MINIMUM_CHROME_VERSION}`);
  }
  if (!same(manifest.permissions, PERMISSIONS)) {
    problems.push(`manifest.json: permissions must be exactly ${JSON.stringify(PERMISSIONS)}`);
  }
  if (!same(manifest.host_permissions, [`${apiOrigin}/*`])) {
    problems.push(`manifest.json: host_permissions must be exactly ["${apiOrigin}/*"]`);
  }
  if (!same(manifest.content_security_policy, { extension_pages: contentSecurityPolicy(apiOrigin) })) {
    problems.push('manifest.json: content_security_policy differs from the required policy');
  }
  if (!same(manifest.background, { service_worker: 'service-worker.js', type: 'module' })) {
    problems.push('manifest.json: unexpected background');
  }
  if (!same(manifest.side_panel, { default_path: 'sidepanel.html' })) {
    problems.push('manifest.json: unexpected side_panel');
  }
  const action = (manifest.action ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(action)) {
    if (key !== 'default_title' && key !== 'default_icon')
      problems.push(`manifest.json: action.${key} is not allowed`);
  }
  if (isProduction && process.env.JAA_SELF_HOSTED !== '1' && 'key' in manifest) {
    problems.push('manifest.json: production must not carry a "key" (only the self-hosted build does)');
  }
  if (target.target !== 'production' && manifest.key !== readExtensionKey(target.target).key) {
    problems.push(`manifest.json: "key" must be the committed ${target.target} public key`);
  }
  const referenced = [
    manifest.background?.service_worker,
    manifest.side_panel?.default_path,
    ...Object.values((manifest.icons ?? {}) as Record<string, string>),
    ...Object.values((action.default_icon ?? {}) as Record<string, string>),
  ];
  for (const ref of referenced) {
    if (typeof ref !== 'string' || !existsSync(path.join(dir, ref))) {
      problems.push(`manifest.json: referenced file is missing: ${String(ref)}`);
    }
  }

  // --- every emitted file ---------------------------------------------------------------------
  for (const name of files) {
    // latin1 keeps a 1:1 byte mapping, so binary files (icons) are scanned for ASCII strings too.
    const raw = readFileSync(path.join(dir, name), 'latin1');
    if (isProduction) {
      const lower = raw.toLowerCase();
      for (const forbidden of PRODUCTION_FORBIDDEN_STRINGS) {
        if (lower.includes(forbidden.toLowerCase())) {
          problems.push(`${name}: contains "${forbidden}", which is forbidden in a production package`);
        }
      }
    }
    if (!TEXT_FILE.test(name)) continue;
    if (/sourceMappingURL=/.test(raw)) problems.push(`${name}: contains a sourceMappingURL`);
    if (name === 'manifest.json') continue;
    for (const marker of SCHEMA_LIBRARY_MARKERS) {
      if (raw.includes(marker)) {
        problems.push(`${name}: contains "${marker}": the schema library must not be bundled`);
      }
    }
    if (/\beval\s*\(/.test(raw)) problems.push(`${name}: contains eval(`);
    if (/\bnew\s+Function\b/.test(raw)) problems.push(`${name}: contains new Function`);
    if (/\bimportScripts\s*\(/.test(raw)) problems.push(`${name}: contains importScripts(`);
    const urls = new Set(raw.match(/\b(?:https?|wss?|ftp):\/\/[^\s"'`<>\\)]+/g) ?? []);
    for (const url of urls) {
      const allowed =
        url === apiOrigin ||
        url.startsWith(`${apiOrigin}/`) ||
        ALLOWED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
      // Dev-only helpers of the local-test target may mention loopback addresses; nothing else may.
      const loopback = target.target === 'local-test' && /^http:\/\/127\.0\.0\.1[:/]/.test(url);
      if (!allowed && !loopback) problems.push(`${name}: unexpected URL ${url}`);
    }
  }

  // --- extension pages: no inline code, only relative references to packaged files ------------
  for (const name of files.filter((file) => file.endsWith('.html'))) {
    const html = read(name);
    for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
      if (!/\bsrc=/.test(tag)) problems.push(`${name}: inline <script>`);
      if (!/\btype="module"/.test(tag)) problems.push(`${name}: non-module script ${tag}`);
    }
    if (/<style\b/i.test(html)) problems.push(`${name}: inline <style>`);
    if (/\sstyle\s*=/i.test(html)) problems.push(`${name}: inline style attribute`);
    if (/\son[a-z]+\s*=/i.test(html)) problems.push(`${name}: inline event handler attribute`);
    for (const match of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      const ref = match[1] ?? '';
      if (!ref.startsWith('./')) problems.push(`${name}: non-relative reference ${ref}`);
      else if (!files.includes(path.posix.join(path.posix.dirname(name), ref))) {
        problems.push(`${name}: missing file ${ref}`);
      }
    }
  }

  // --- scripts: static relative imports only; the worker graph must be DOM-free ----------------
  const importsOf = (name: string): string[] => {
    const specs: string[] = [];
    const code = read(name);
    const found = [
      ...code.matchAll(/^\s*import\s*["']([^"'\n]+)["']/gm),
      ...code.matchAll(/^\s*(?:import|export|\})[^'"\n=]*?\bfrom\s*["']([^"'\n]+)["'];?[ \t]*$/gm),
    ];
    for (const match of found) {
      const spec = match[1] ?? '';
      if (!spec.startsWith('./') && !spec.startsWith('../')) {
        problems.push(`${name}: non-relative import ${spec}`);
      } else {
        specs.push(path.posix.join(path.posix.dirname(name), spec));
      }
    }
    return specs;
  };
  for (const name of files.filter((file) => file.endsWith('.js'))) importsOf(name);

  const seen = new Set<string>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    if (!files.includes(name)) {
      problems.push(`service worker imports a missing file: ${name}`);
      return;
    }
    // The bundle is not minified, so source comments are still there: look at code only.
    const code = read(name)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    if (/\bimport\s*\(/.test(code)) {
      problems.push(`${name}: dynamic import() is not supported in extension service workers`);
    }
    if (/(?<![.\w$])(?:document|window|localStorage)\.[A-Za-z_$]/.test(code)) {
      problems.push(`${name}: DOM global reachable from the service worker`);
    }
    for (const spec of importsOf(name)) walk(spec);
  };
  if (files.includes('service-worker.js')) walk('service-worker.js');

  const unique = [...new Set(problems)];
  return { ok: unique.length === 0, problems: unique, files };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dir, targetName] = process.argv.slice(2);
  if (dir === undefined || targetName === undefined) {
    console.error('usage: verify-artifact.ts <built-extension-dir> <production|staging|local-test>');
    process.exit(2);
  }
  const result = verifyArtifact(dir, resolveTarget(targetName));
  if (!result.ok) {
    console.error(`${result.problems.length} problem(s) in ${dir}:`);
    for (const problem of result.problems) console.error(`  x ${problem}`);
    process.exit(1);
  }
  console.log(`OK: ${dir} passes the ${targetName} artifact checks (${result.files.length} files)`);
}
