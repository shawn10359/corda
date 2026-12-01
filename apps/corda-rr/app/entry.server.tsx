import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { AppLoadContext, EntryContext } from 'react-router';
import { createReadableStreamFromReadable } from '@react-router/node';
import { ServerRouter } from 'react-router';
import { isbot } from 'isbot';
import type { RenderToPipeableStreamOptions } from 'react-dom/server';
import { renderToPipeableStream } from 'react-dom/server';
import * as Sentry from '@sentry/react-router';

import { NonceContext } from '@/lib/nonce';
import { applySecurityHeaders } from '@/lib/security-headers';
import { buildVersion } from '@/lib/build-version';
import { scrubEmails } from '@/lib/sentry-scrub';

console.log(`corda-rr ${buildVersion()} starting`);

const cutoffInterval = process.env.PUBLIC_TEST_NAV_CUTOFF_INTERVAL_MINUTES?.trim();
if (cutoffInterval && !/^[1-9]\d*$/.test(cutoffInterval)) {
  throw new Error(`PUBLIC_TEST_NAV_CUTOFF_INTERVAL_MINUTES must be a positive whole number, got "${cutoffInterval}"`);
}

if (process.env.PUBLIC_SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    release: buildVersion(),
    tracesSampleRate: 0.0,
    beforeSend: scrubEmails,
    beforeBreadcrumb: scrubEmails,
  });
}

export const streamTimeout = 5_000;

/** Data requests bypass `handleRequest`. */
export function handleDataRequest(response: Response): Response {
  applySecurityHeaders(response.headers);
  return response;
}

export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext
) {
  const nonce = randomBytes(16).toString('base64');
  applySecurityHeaders(responseHeaders, nonce);

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get('user-agent');

    const readyOption: keyof RenderToPipeableStreamOptions = (userAgent && isbot(userAgent)) || routerContext.isSpaMode ? 'onAllReady' : 'onShellReady';

    const { pipe, abort } = renderToPipeableStream(
      <NonceContext.Provider value={nonce}>
        <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
      </NonceContext.Provider>,
      {
        nonce,
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough();
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set('Content-Type', 'text/html');

          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            })
          );

          pipe(body);
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          if (shellRendered) {
            console.error(error);
          }
        },
      }
    );

    setTimeout(abort, streamTimeout + 1000);
  });
}
