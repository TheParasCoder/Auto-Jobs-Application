// Build constants (replaced at build time, see vite.config.ts). `__JAA_DEV_AUTH__` is deliberately not
// re-exported: dev-only code must test the bare constant so the bundler can drop the whole branch.
export const PRODUCT_NAME = 'Job Application Assistant';
export const PRODUCT_TAGLINE = 'Find jobs and prepare applications from your own CV.';

export const TARGET = __JAA_TARGET__;
export const API_ORIGIN = __JAA_API_ORIGIN__;
export const VERSION = __JAA_VERSION__;

export type BuildTarget = typeof TARGET;

/** Label for the "this is not the real product" banner; null for the production build. */
export function nonProductionLabel(target: BuildTarget = TARGET): string | null {
  if (target === 'staging') return 'Staging build';
  if (target === 'local-test') return 'Local test build';
  return null;
}
