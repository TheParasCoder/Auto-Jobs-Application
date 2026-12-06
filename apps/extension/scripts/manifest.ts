// Generates manifest.json for a build target. The allowlist in verify-artifact.ts mirrors this file.
import { readExtensionKey } from './extension-key';
import type { ResolvedTarget } from './targets';

export const PERMISSIONS = ['identity', 'sidePanel', 'storage'] as const;
export const MINIMUM_CHROME_VERSION = '116';
export const ICON_SIZES = [16, 32, 48, 128] as const;

export const DESCRIPTION =
  'Find jobs on public job boards and prepare applications from your own CV, in the side panel.';

export function contentSecurityPolicy(apiOrigin: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${apiOrigin}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const iconPath = (size: number): string => `icons/icon-${size}.png`;

export function createManifest(target: ResolvedTarget): chrome.runtime.ManifestV3 {
  if (DESCRIPTION.length > 132) throw new Error('manifest description is longer than 132 characters');
  const origin = new URL(target.apiOrigin).origin;
  const manifest: chrome.runtime.ManifestV3 = {
    manifest_version: 3,
    name: target.name,
    description: DESCRIPTION,
    version: target.version,
    minimum_chrome_version: MINIMUM_CHROME_VERSION,
    icons: Object.fromEntries(ICON_SIZES.map((size) => [size, iconPath(size)])),
    // No default_popup: the toolbar button opens the side panel (see the service worker).
    action: {
      default_title: `Open ${target.name}`,
      default_icon: { 16: iconPath(16), 32: iconPath(32) },
    },
    side_panel: { default_path: 'sidepanel.html' },
    background: { service_worker: 'service-worker.js', type: 'module' },
    permissions: [...PERMISSIONS],
    host_permissions: [`${origin}/*`],
    content_security_policy: { extension_pages: contentSecurityPolicy(origin) },
  };
  // Public key only, and never for production: the Web Store assigns that id.
  if (target.target !== 'production') manifest.key = readExtensionKey(target.target).key;
  return manifest;
}
