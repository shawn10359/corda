import { defineConfig, searchForWorkspaceRoot } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), react()],
  // Match corda-rr: PUBLIC_* is browser-visible and must never hold secrets.
  envPrefix: ['VITE_', 'PUBLIC_'],
  server: {
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL('../../target/idl', import.meta.url))],
    },
    proxy: {
      '/api/curator': {
        target: process.env.VITE_CURATOR_BACKEND_URL || 'http://127.0.0.1:8281',
        changeOrigin: true,
      },
      // Sign-in lives on the backend, and the session cookie is only sent to the
      // dev server's own origin — so this has to be proxied too, not linked to
      // the backend directly.
      '/api/auth': {
        target: process.env.VITE_CURATOR_BACKEND_URL || 'http://127.0.0.1:8281',
        changeOrigin: true,
      },
    },
  },
  define: {
    'process.env': {},
    global: 'globalThis',
  },
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
      buffer: 'buffer/',
    },
  },
  optimizeDeps: {
    include: ['buffer', '@anchor-lang/core', '@solana/web3.js'],
    esbuildOptions: {
      define: {
        global: 'globalThis',
      },
    },
  },
  build: {
    commonjsOptions: {
      transformMixedEsModules: true,
    },
  },
});
