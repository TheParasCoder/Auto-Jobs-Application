import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { createManifest } from './scripts/manifest';
import { resolveTarget, type ResolvedTarget } from './scripts/targets';

const extensionManifest = (target: ResolvedTarget): Plugin => ({
  name: 'jaa:extension-manifest',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'manifest.json',
      source: `${JSON.stringify(createManifest(target), null, 2)}\n`,
    });
  },
});

// The Vite mode is the build target: production | staging | local-test.
export default defineConfig(({ mode }) => {
  const target = resolveTarget(mode);
  return {
    root: import.meta.dirname,
    base: './',
    publicDir: 'public',
    // No .env files: targets are resolved by scripts/targets.ts from process.env only.
    envDir: false,
    plugins: [react(), extensionManifest(target)],
    input: {
      sidepanel: 'sidepanel.html',
      'service-worker': 'src/background/service-worker.ts',
    },
    define: {
      __JAA_TARGET__: JSON.stringify(target.target),
      __JAA_API_ORIGIN__: JSON.stringify(target.apiOrigin),
      __JAA_DEV_AUTH__: JSON.stringify(target.devAuth),
      __JAA_VERSION__: JSON.stringify(target.version),
    },
    build: {
      outDir: `dist/${target.target}`,
      emptyOutDir: true,
      // The floor of the product: side panel opening on a user gesture (Chrome 116).
      target: 'chrome116',
      // Not minified on purpose: reviewers read the code as authored. Dead-code elimination through
      // the build-time constants still removes dev-only modules (scripts/verify-artifact.ts proves it).
      minify: false,
      sourcemap: false,
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      rolldownOptions: {
        output: {
          entryFileNames: (chunk) =>
            chunk.name === 'service-worker' ? 'service-worker.js' : 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
