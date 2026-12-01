import { startTransition, StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { HydratedRouter } from 'react-router/dom';
import * as Sentry from '@sentry/react-router';
import { Buffer } from 'buffer';
import { runtimeEnv } from '@/lib/runtime-env';
import { initAnalytics } from '@/lib/analytics';
import { scrubEmails } from '@/lib/sentry-scrub';

// @solana/web3.js + SPL helpers (lazy-loaded by the write path)
// expect a global Buffer in the browser; Vite does not polyfill it.
if (typeof globalThis.Buffer === 'undefined') {
  globalThis.Buffer = Buffer;
}

// window.ENV is injected in <head> before this bundle, so it is set by now.
const sentryDsn = runtimeEnv('PUBLIC_SENTRY_DSN') ?? import.meta.env.PUBLIC_SENTRY_DSN;
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.MODE,
    release: runtimeEnv('BUILD_VERSION'),
    tracesSampleRate: 0.0,
    beforeSend: scrubEmails,
    beforeBreadcrumb: scrubEmails,
  });
}

initAnalytics();

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>
  );
});
