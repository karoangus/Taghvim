import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const appDir = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(readFileSync(resolve(appDir, '../package.json'), 'utf8'));

export default defineConfig({
  // Relative base so the build works on ANY host/path:
  // GitHub Pages sub-path (karoangus.github.io/Taghvim/), previews, custom domains.
  base: './',
  define: { __LP_APP_VERSION__: JSON.stringify(packageJson.version) },
  plugins: [react()],
  build: {
    // Static vendor chunks are discovered through the entry module. Avoid a
    // second preload pass (and its polyfill) for this small offline-first app.
    modulePreload: false,
    // GitHub Pages publishes the ROOT of the main branch, so the production
    // build is written to the repository root (committed by the deploy workflow).
    outDir: resolve(appDir, '..'),
    emptyOutDir: false, // never wipe the repo — only overwritten build artifacts
    rollupOptions: {
      output: {
        // Keep the stable runtime and icon set in separately cacheable chunks.
        // Vite still fingerprints every chunk, and the offline shell precaches all of them.
        manualChunks(id) {
          if (id.includes('/node_modules/react') || id.includes('/node_modules/scheduler/')) return 'react-vendor';
          if (id.includes('/node_modules/lucide-react/')) return 'icons';
          return undefined;
        },
      },
    },
  },
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true },
});
