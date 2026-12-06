// Single source of truth for the per-target build settings (used by vite.config.ts and every script).
import { readFileSync } from 'node:fs';

export const TARGET_NAMES = ['production', 'staging', 'local-test'] as const;
export type TargetName = (typeof TARGET_NAMES)[number];

export const PRODUCT_NAME = 'Job Application Assistant';
/** 127.0.0.1 rather than a host name: no IPv6 / DNS ambiguity on Windows and in CI. */
export const LOCAL_TEST_API_ORIGIN = 'http://127.0.0.1:8787';

export interface ResolvedTarget {
  target: TargetName;
  /** Chrome extension version: 1 to 4 dot-separated integers, taken from package.json. */
  version: string;
  /** Scheme + host (+ port), no trailing slash. */
  apiOrigin: string;
  name: string;
  /** Dev sign-in UI is compiled in only when true. */
  devAuth: boolean;
  /** The manifest carries a committed public key (stable extension id) for this target. */
  hasKey: boolean;
  /** True when the production origin is the placeholder from release.config.json. */
  placeholderOrigin: boolean;
  warnings: string[];
}

interface ReleaseConfig {
  productionApiOriginPlaceholder: string;
}

type Env = Record<string, string | undefined>;

const readJson = (relative: string): unknown =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as unknown;

function readVersion(): string {
  const pkg = readJson('../package.json') as { version?: unknown };
  const version = typeof pkg.version === 'string' ? pkg.version : '';
  const parts = version.split('.');
  const valid =
    parts.length >= 1 &&
    parts.length <= 4 &&
    parts.every((part) => /^(0|[1-9]\d{0,4})$/.test(part) && Number(part) <= 65_535);
  if (!valid) throw new Error(`package.json version "${version}" is not a valid Chrome extension version`);
  return version;
}

function readReleaseConfig(): ReleaseConfig {
  const config = readJson('../release.config.json') as Partial<ReleaseConfig>;
  if (typeof config.productionApiOriginPlaceholder !== 'string') {
    throw new Error('release.config.json: productionApiOriginPlaceholder must be a string');
  }
  return { productionApiOriginPlaceholder: config.productionApiOriginPlaceholder };
}

const RESERVED_TLDS = ['example', 'test', 'invalid', 'localhost', 'local', 'internal'];

function isIpLiteral(hostname: string): boolean {
  return hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(hostname);
}

/** A deployable API origin: https, a real multi-label host name, nothing but the origin. */
export function parseHttpsOrigin(value: string, variable: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} is not a URL: "${value}"`);
  }
  if (url.protocol !== 'https:') throw new Error(`${variable} must start with https://`);
  if (url.username !== '' || url.password !== '') throw new Error(`${variable} must not contain credentials`);
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`${variable} must be an origin only (no path, query or fragment)`);
  }
  if (isIpLiteral(url.hostname) || !url.hostname.includes('.') || url.hostname.endsWith('.localhost')) {
    throw new Error(`${variable} must be a public host name, not localhost or an IP address`);
  }
  return url.origin;
}

function isReservedHost(origin: string): boolean {
  const tld = new URL(origin).hostname.split('.').at(-1) ?? '';
  return RESERVED_TLDS.includes(tld);
}

export function isTargetName(value: string): value is TargetName {
  return (TARGET_NAMES as readonly string[]).includes(value);
}

/**
 * `JAA_RELEASE_STRICT=1` (set by `build:release`) refuses to build production against the placeholder
 * origin or any reserved host name: a Web Store package must point at the real API.
 */
export function resolveTarget(target: string, env: Env = process.env): ResolvedTarget {
  if (!isTargetName(target)) {
    throw new Error(`Unknown build target "${target}". Use one of: ${TARGET_NAMES.join(', ')}`);
  }
  const version = readVersion();
  const warnings: string[] = [];

  if (target === 'local-test') {
    return {
      target,
      version,
      apiOrigin: LOCAL_TEST_API_ORIGIN,
      name: `${PRODUCT_NAME} (Local Test)`,
      devAuth: true,
      hasKey: true,
      placeholderOrigin: false,
      warnings,
    };
  }

  if (target === 'staging') {
    const raw = env.JAA_STAGING_API_ORIGIN;
    if (raw === undefined || raw === '') {
      throw new Error('The staging build needs JAA_STAGING_API_ORIGIN (an https:// origin).');
    }
    return {
      target,
      version,
      apiOrigin: parseHttpsOrigin(raw, 'JAA_STAGING_API_ORIGIN'),
      name: `${PRODUCT_NAME} (Staging)`,
      devAuth: true,
      hasKey: true,
      placeholderOrigin: false,
      warnings,
    };
  }

  const strict = env.JAA_RELEASE_STRICT === '1';
  const raw = env.JAA_PRODUCTION_API_ORIGIN;
  const fromEnv = raw !== undefined && raw !== '';
  const apiOrigin = fromEnv
    ? parseHttpsOrigin(raw, 'JAA_PRODUCTION_API_ORIGIN')
    : parseHttpsOrigin(
        readReleaseConfig().productionApiOriginPlaceholder,
        'release.config.json productionApiOriginPlaceholder',
      );
  const placeholderOrigin = !fromEnv;
  if (strict && (placeholderOrigin || isReservedHost(apiOrigin))) {
    throw new Error(
      'Release build refused: set JAA_PRODUCTION_API_ORIGIN to the real production API origin ' +
        `(got ${placeholderOrigin ? 'the placeholder from release.config.json' : apiOrigin}).`,
    );
  }
  if (placeholderOrigin) {
    warnings.push(
      `JAA_PRODUCTION_API_ORIGIN is not set: the production build points at the PLACEHOLDER ${apiOrigin}. ` +
        'This package cannot reach a real API and must not be uploaded. Use build:release for a store package.',
    );
  }
  return {
    target,
    version,
    apiOrigin,
    name: PRODUCT_NAME,
    devAuth: false,
    hasKey: false,
    placeholderOrigin,
    warnings,
  };
}
