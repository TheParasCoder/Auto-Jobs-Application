// Builds the real packages (production twice, local-test once) in a child process and checks what
// would be shipped. Nothing here touches dist/ or release/ of the working tree.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readExtensionKey } from '../scripts/extension-key';
import { contentSecurityPolicy } from '../scripts/manifest';
import { LOCAL_TEST_API_ORIGIN, resolveTarget, type ResolvedTarget } from '../scripts/targets';
import { DEV_ONLY_MARKER, PRODUCTION_FORBIDDEN_STRINGS, verifyArtifact } from '../scripts/verify-artifact';
import { listFiles } from '../scripts/zip';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLACEHOLDER_ORIGIN = 'https://api.job-application-assistant.example';
const TSX_CLI = createRequire(import.meta.url).resolve('tsx/cli');

// The build must not inherit the test runner's environment (NODE_ENV=test would bundle React's
// development build) or a developer's real origins.
function buildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'NODE_ENV' || key === 'TEST' || key.startsWith('VITEST') || key.startsWith('JAA_')) continue;
    env[key] = value;
  }
  return env;
}

function build(outRoot: string, ...targets: string[]): void {
  execFileSync(process.execPath, [TSX_CLI, 'scripts/build.ts', ...targets, '--out-root', outRoot], {
    cwd: PACKAGE_ROOT,
    env: buildEnv(),
    stdio: 'pipe',
    timeout: 240_000,
  });
}

type Manifest = Record<string, unknown>;

let work: string;
const dist = (root: 'a' | 'b', target: string): string => path.join(work, root, 'dist', target);
const zipFile = (root: 'a' | 'b', target: string): string => {
  const dir = path.join(work, root, 'release');
  const name = readdirSync(dir).find((file) => file.startsWith(`job-application-assistant-${target}-`));
  if (name === undefined) throw new Error(`no ${target} zip in ${dir}`);
  return path.join(dir, name);
};
const allText = (dir: string): string =>
  listFiles(dir)
    .map((name) => readFileSync(path.join(dir, name), 'latin1'))
    .join('\n');
const manifestOf = (dir: string): Manifest =>
  JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Manifest;

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'jaa-extension-artifact-'));
  build(path.join(work, 'a'), 'production', 'local-test');
  build(path.join(work, 'b'), 'production');
}, 480_000);

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('production package', () => {
  it('has exactly the allowed manifest', () => {
    const manifest = manifestOf(dist('a', 'production'));
    expect(Object.keys(manifest).sort()).toEqual([
      'action',
      'background',
      'content_security_policy',
      'description',
      'host_permissions',
      'icons',
      'manifest_version',
      'minimum_chrome_version',
      'name',
      'permissions',
      'side_panel',
      'version',
    ]);
    expect(manifest).toMatchObject({
      manifest_version: 3,
      name: 'Job Application Assistant',
      minimum_chrome_version: '116',
      permissions: ['identity', 'sidePanel', 'storage'],
      host_permissions: [`${PLACEHOLDER_ORIGIN}/*`],
      background: { service_worker: 'service-worker.js', type: 'module' },
      side_panel: { default_path: 'sidepanel.html' },
      content_security_policy: {
        extension_pages:
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
          `connect-src ${PLACEHOLDER_ORIGIN}; object-src 'none'; base-uri 'none'; form-action 'none'; ` +
          "frame-ancestors 'none'",
      },
    });
    expect(manifest.content_security_policy).toEqual({
      extension_pages: contentSecurityPolicy(PLACEHOLDER_ORIGIN),
    });
    expect(manifest.action).not.toHaveProperty('default_popup');
    for (const forbidden of [
      'key',
      'content_scripts',
      'web_accessible_resources',
      'externally_connectable',
      'options_page',
      'optional_permissions',
      'optional_host_permissions',
    ]) {
      expect(manifest).not.toHaveProperty(forbidden);
    }
  });

  it('contains no dev-only code, no loopback address and no fixture identifiers in any file', () => {
    const text = allText(dist('a', 'production')).toLowerCase();
    for (const forbidden of PRODUCTION_FORBIDDEN_STRINGS) {
      expect(text.includes(forbidden.toLowerCase()), `production contains "${forbidden}"`).toBe(false);
    }
    expect(text).not.toContain('use a demo account');
    expect(text).not.toContain('auth/dev');
  });

  it('has no source maps, no eval, no inline or remote script, and passes the full audit', () => {
    const dir = dist('a', 'production');
    const files = listFiles(dir);
    expect(files.filter((name) => name.endsWith('.map'))).toEqual([]);
    expect(allText(dir)).not.toContain('sourceMappingURL');
    const html = readFileSync(path.join(dir, 'sidepanel.html'), 'utf8');
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatch(/type="module"[^>]*src="\.\/assets\/[^"]+\.js"/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(files).toContain('service-worker.js');
    expect(files.filter((name) => name.startsWith('icons/'))).toHaveLength(4);

    expect(verifyArtifact(dir, resolveTarget('production', {}))).toMatchObject({ ok: true, problems: [] });
  });

  it('is zipped with manifest.json at the root, byte for byte the same across two builds', () => {
    const first = readFileSync(zipFile('a', 'production'));
    const second = readFileSync(zipFile('b', 'production'));
    expect(first.equals(second)).toBe(true);

    const entries = Object.keys(unzipSync(first));
    expect(entries).toContain('manifest.json');
    expect(entries).toEqual(listFiles(dist('a', 'production')));
    expect(entries.every((name) => !name.startsWith('/') && !name.includes('\\'))).toBe(true);
    expect(path.basename(zipFile('a', 'production'))).toMatch(
      /^job-application-assistant-production-\d+\.\d+\.\d+\.zip$/,
    );
  });
});

describe('local-test package', () => {
  it('has the dev sign-in code, the loopback API origin and the committed key', () => {
    const dir = dist('a', 'local-test');
    const text = allText(dir);
    expect(text).toContain(DEV_ONLY_MARKER);
    expect(text).toContain('Use a demo account');
    expect(text).toContain(LOCAL_TEST_API_ORIGIN);

    const manifest = manifestOf(dir);
    expect(manifest).toMatchObject({
      name: 'Job Application Assistant (Local Test)',
      permissions: ['identity', 'sidePanel', 'storage'],
      host_permissions: [`${LOCAL_TEST_API_ORIGIN}/*`],
      key: readExtensionKey('local-test').key,
    });
    expect(verifyArtifact(dir, resolveTarget('local-test', {}))).toMatchObject({ ok: true });
    expect(Object.keys(unzipSync(readFileSync(zipFile('a', 'local-test'))))).toContain('manifest.json');
  });

  it('would not pass as a production package', () => {
    const verdict = verifyArtifact(dist('a', 'local-test'), resolveTarget('production', {}));
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join('\n')).toMatch(/127\.0\.0\.1/);
    expect(verdict.problems.join('\n')).toMatch(/must not carry a "key"/);
  });
});

describe('verifyArtifact catches violations', () => {
  const production = (): ResolvedTarget => resolveTarget('production', {});
  const tampered = (change: (dir: string) => void): string => {
    const dir = mkdtempSync(path.join(work, 'tampered-'));
    cpSync(dist('a', 'production'), dir, { recursive: true });
    change(dir);
    return verifyArtifact(dir, production()).problems.join('\n');
  };
  const editManifest = (dir: string, change: (manifest: Manifest) => void): void => {
    const manifest = manifestOf(dir);
    change(manifest);
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  };
  const extraScript = (code: string): string =>
    tampered((dir) => writeFileSync(path.join(dir, 'assets', 'extra.js'), code));

  const MANIFEST_VIOLATIONS: [string, (manifest: Manifest) => void][] = [
    ['an extra permission', (m) => void (m.permissions = ['identity', 'sidePanel', 'storage', 'tabs'])],
    [
      'a job portal host permission',
      (m) => void (m.host_permissions = [`${PLACEHOLDER_ORIGIN}/*`, 'https://www.linkedin.com/*']),
    ],
    ['content scripts', (m) => void (m.content_scripts = [{ matches: ['<all_urls>'], js: ['x.js'] }])],
    ['web accessible resources', (m) => void (m.web_accessible_resources = [])],
    [
      'a weaker CSP',
      (m) => void (m.content_security_policy = { extension_pages: "script-src 'self' 'unsafe-eval'" }),
    ],
    ['a popup', (m) => void (m.action = { default_popup: 'popup.html' })],
    ['a key', (m) => void (m.key = readExtensionKey('local-test').key)],
  ];

  it.each(MANIFEST_VIOLATIONS)('rejects %s in the manifest', (_name, change) => {
    expect(tampered((dir) => editManifest(dir, change))).not.toBe('');
  });

  it('rejects forbidden strings, source maps, remote URLs and eval in emitted files', () => {
    expect(extraScript('const api = "http://localhost:8787";')).toMatch(/localhost/);
    expect(extraScript('const board = "acmenetworks";')).toMatch(/acmenetworks/);
    expect(extraScript('const host = "careers.initech.example";')).toMatch(/initech/);
    expect(extraScript('class ZodError extends Error {}')).toMatch(/schema library/);
    expect(extraScript('schema.safeParse(value);')).toMatch(/schema library/);
    expect(extraScript('fetch("https://cdn.example.net/lib.js");')).toMatch(/unexpected URL/);
    expect(extraScript('eval("1")')).toMatch(/eval/);
    expect(extraScript('import "https://cdn.example.net/x.js";')).toMatch(/non-relative import/);
    expect(tampered((dir) => writeFileSync(path.join(dir, 'assets', 'extra.js.map'), '{}'))).toMatch(
      /source maps/,
    );
    expect(
      tampered((dir) => {
        const file = path.join(dir, 'sidepanel.html');
        writeFileSync(
          file,
          readFileSync(file, 'utf8').replace('</body>', '<script>alert(1)</script></body>'),
        );
      }),
    ).toMatch(/inline <script>/);
  });
});

describe('build targets', () => {
  it('uses the placeholder for production with a loud warning, and refuses it for a release', () => {
    const relaxed = resolveTarget('production', {});
    expect(relaxed).toMatchObject({
      apiOrigin: PLACEHOLDER_ORIGIN,
      placeholderOrigin: true,
      devAuth: false,
      hasKey: false,
    });
    expect(relaxed.warnings.join(' ')).toMatch(/PLACEHOLDER/);

    expect(() => resolveTarget('production', { JAA_RELEASE_STRICT: '1' })).toThrow(/Release build refused/);
    expect(() =>
      resolveTarget('production', {
        JAA_RELEASE_STRICT: '1',
        JAA_PRODUCTION_API_ORIGIN: 'https://api.jobs.example',
      }),
    ).toThrow(/Release build refused/);
    expect(
      resolveTarget('production', {
        JAA_RELEASE_STRICT: '1',
        JAA_PRODUCTION_API_ORIGIN: 'https://api.jobassistant.app',
      }),
    ).toMatchObject({ apiOrigin: 'https://api.jobassistant.app', placeholderOrigin: false, warnings: [] });
  });

  it.each([
    'http://api.jobassistant.app',
    'https://localhost',
    'https://127.0.0.1',
    'https://10.0.0.5:8443',
    'https://api.jobassistant.app/v1',
    'https://user:pw@api.jobassistant.app',
    'not a url',
  ])('rejects the production origin %s', (origin) => {
    expect(() => resolveTarget('production', { JAA_PRODUCTION_API_ORIGIN: origin })).toThrow();
  });

  it('requires an https origin for staging and keeps the dev sign-in and the committed key there', () => {
    expect(() => resolveTarget('staging', {})).toThrow(/JAA_STAGING_API_ORIGIN/);
    expect(() =>
      resolveTarget('staging', { JAA_STAGING_API_ORIGIN: 'http://staging.jobassistant.app' }),
    ).toThrow(/https/);
    expect(
      resolveTarget('staging', { JAA_STAGING_API_ORIGIN: 'https://staging.jobassistant.app/' }),
    ).toMatchObject({
      apiOrigin: 'https://staging.jobassistant.app',
      name: 'Job Application Assistant (Staging)',
      devAuth: true,
      hasKey: true,
    });
    expect(() => resolveTarget('preview', {})).toThrow(/Unknown build target/);
  });

  it('has two different committed extension ids that match their public keys', () => {
    const local = readExtensionKey('local-test');
    const staging = readExtensionKey('staging');
    expect(local.extensionId).toMatch(/^[a-p]{32}$/);
    expect(staging.extensionId).toMatch(/^[a-p]{32}$/);
    expect(local.extensionId).not.toBe(staging.extensionId);
    // Public halves only: a DER SubjectPublicKeyInfo, never a private key.
    for (const key of [local.key, staging.key]) expect(key).toMatch(/^MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A/);
  });
});
