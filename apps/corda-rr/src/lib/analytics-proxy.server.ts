/// Forwards `/ingest/*` to PostHog, so analytics leaves the browser for our own
/// origin: ad blockers that drop *.posthog.com let it through, and the CSP needs
/// no third-party host. The client's IP is passed on so PostHog's GeoIP still
/// resolves the investor's country rather than this server's. It is taken from
/// Cloudflare's `cf-connecting-ip`, not the client's own `x-forwarded-for`, which
/// a visitor could set to fake their country.

const DEFAULT_POSTHOG_HOST = 'https://eu.i.posthog.com';
const TIMEOUT_MS = 10_000;
/// PostHog batches events; session replay, which sends the large payloads, is off.
const MAX_BODY_BYTES = 1_000_000;

/// Set by Cloudflare, which fronts every environment (see uk-notice-gate.server.ts).
const CLIENT_IP_HEADER = 'cf-connecting-ip';
const FORWARDED_REQUEST_HEADERS = ['content-type', 'content-encoding'];
/// Not content-encoding or content-length: fetch has already decompressed the body.
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'cache-control'];

/// The PostHog URL for a path under `/ingest`. Static files and remote config are
/// served from PostHog's assets host (`eu.i.posthog.com` → `eu-assets.i.posthog.com`).
/// Null for a path that would leave the host.
export function posthogUpstreamUrl(path: string, search: string, host = process.env.POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST): URL | null {
  const base = new URL(host);
  if (path.startsWith('static/') || path.startsWith('array/')) {
    base.hostname = base.hostname.replace(/^([^.]+)\.i\./, '$1-assets.i.');
  }
  const url = new URL(path, `${base.origin}/`);
  if (url.origin !== base.origin || path.split('/').includes('..')) return null;
  url.search = search;
  return url;
}

export async function proxyToPostHog(request: Request, path: string): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405 });
  }
  const incoming = new URL(request.url);
  const upstream = posthogUpstreamUrl(path, incoming.search);
  if (!upstream) return new Response(null, { status: 404 });

  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  // content-length can be absent (chunked) or wrong, so count while reading too.
  const body = request.method === 'POST' ? await readBody(request, MAX_BODY_BYTES) : undefined;
  if (body === null) return new Response(null, { status: 413 });

  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const clientIp = request.headers.get(CLIENT_IP_HEADER);
  if (clientIp) headers.set('x-forwarded-for', clientIp);

  try {
    const res = await fetch(upstream, {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const responseHeaders = new Headers();
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = res.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(res.body, { status: res.status, headers: responseHeaders });
  } catch (error) {
    // Losing an analytics event is harmless: the browser SDK retries failed sends, and no other
    // part of the app waits on this response, so report the failure and move on.
    console.warn('[ingest] posthog unreachable', error instanceof Error ? error.name : error);
    return new Response(null, { status: 502 });
  }
}

/// The request body, or null once it passes `limit` bytes; stops reading there.
async function readBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
