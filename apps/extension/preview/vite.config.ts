// Dev-only Vite config of the preview page (apps/extension/preview). It is never part of an
// extension build: scripts/build.ts uses ../vite.config.ts, whose inputs are sidepanel.html and the
// service worker only. Start it with scripts/screenshot.ts, or by hand:
//   pnpm --filter @jaa/extension exec vite --config preview/vite.config.ts
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The look of the published product by default; JAA_PREVIEW_TARGET=staging shows the build chip.
const target = process.env.JAA_PREVIEW_TARGET === 'staging' ? 'staging' : 'production';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  publicDir: '../public',
  envDir: false,
  clearScreen: false,
  plugins: [react()],
  define: {
    __JAA_TARGET__: JSON.stringify(target),
    __JAA_API_ORIGIN__: JSON.stringify('https://api.preview.example'),
    __JAA_DEV_AUTH__: 'false',
    __JAA_VERSION__: JSON.stringify('0.0.0-preview'),
  },
});
