// Build-time constants injected by Vite `define` (see vite.config.ts and scripts/targets.ts).
// Guard dev-only code with `if (__JAA_DEV_AUTH__) { ... }` directly, so the bundler can remove it.
declare global {
  const __JAA_TARGET__: 'production' | 'staging' | 'local-test';
  const __JAA_API_ORIGIN__: string;
  const __JAA_DEV_AUTH__: boolean;
  const __JAA_VERSION__: string;
}

export {};
