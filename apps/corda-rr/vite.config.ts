import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const isStorybook = process.env.STORYBOOK === 'true';

/// A hash of the Tailwind build, appended to the stylesheet URL in root.tsx.
/// `/styles.css` is not a Vite asset, so it has no hashed name, and Cloudflare
/// caches it: without a version a deploy can pair new markup with old CSS.
/// `build:css` runs before `react-router build`, so the file is current here.
function stylesVersion(): string {
  try {
    return createHash('sha256')
      .update(readFileSync(path.resolve(__dirname, 'public/styles.css')))
      .digest('hex')
      .slice(0, 12);
  } catch {
    return 'dev';
  }
}

export default defineConfig({
  plugins: isStorybook ? [] : [reactRouter()],
  define: {
    __STYLES_VERSION__: JSON.stringify(stylesVersion()),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '~': path.resolve(__dirname, './app'),
    },
  },
  // Vite exposes any env var matching one of these prefixes to client code
  // via `import.meta.env.<NAME>`. Server-only vars (SESSION_SECRET)
  // intentionally have NO prefix and stay accessible only via
  // `process.env.<NAME>` inside loaders / actions.
  envPrefix: ['VITE_', 'PUBLIC_'],
});
