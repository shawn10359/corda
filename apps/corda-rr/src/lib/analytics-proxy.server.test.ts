import { afterEach, describe, expect, it, vi } from 'vitest';

import { posthogUpstreamUrl, proxyToPostHog } from '@/lib/analytics-proxy.server';

describe('posthog proxy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.POSTHOG_HOST;
  });

  it('sends events to the ingestion host and static files to the assets host', () => {
    expect(posthogUpstreamUrl('e/', '?ip=0')?.href).toBe('https://eu.i.posthog.com/e/?ip=0');
    expect(posthogUpstreamUrl('static/array.js', '')?.href).toBe('https://eu-assets.i.posthog.com/static/array.js');
    expect(posthogUpstreamUrl('array/phc_x/config', '')?.origin).toBe('https://eu-assets.i.posthog.com');
  });

  it('follows POSTHOG_HOST', () => {
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
    expect(posthogUpstreamUrl('e/', '')?.origin).toBe('https://us.i.posthog.com');
  });

  it('refuses a path that would leave the host', () => {
    expect(posthogUpstreamUrl('//evil.example/x', '')).toBeNull();
    expect(posthogUpstreamUrl('../x', '')).toBeNull();
  });

  it("forwards the body and Cloudflare's client IP, and nothing that identifies the session", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'x=1' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await proxyToPostHog(
      new Request('https://app.corda.xyz/ingest/e/?compression=gzip-js', {
        method: 'POST',
        body: 'payload',
        headers: {
          'content-type': 'text/plain',
          'cf-connecting-ip': '203.0.113.7',
          'x-forwarded-for': '198.51.100.1',
          cookie: 'session=secret',
          authorization: 'Bearer token',
        },
      }),
      'e/'
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://eu.i.posthog.com/e/?compression=gzip-js');
    const headers = init.headers as Headers;
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('authorization')).toBeNull();
    expect(new TextDecoder().decode(init.body)).toBe('payload');
  });

  it('answers 502 rather than throwing when PostHog is down', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const res = await proxyToPostHog(new Request('https://app.corda.xyz/ingest/e/'), 'e/');
    expect(res.status).toBe(502);
  });

  it('does not pass on an x-forwarded-for the client set itself', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await proxyToPostHog(
      new Request('https://app.corda.xyz/ingest/e/', {
        method: 'POST',
        body: 'payload',
        headers: { 'x-forwarded-for': '198.51.100.1' },
      }),
      'e/'
    );
    expect((fetchMock.mock.calls[0][1].headers as Headers).get('x-forwarded-for')).toBeNull();
  });

  it('rejects a body over the limit that does not declare its length', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const chunk = new Uint8Array(400_000);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    const res = await proxyToPostHog(new Request('https://app.corda.xyz/ingest/e/', { method: 'POST', body, duplex: 'half' } as RequestInit), 'e/');
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects other methods and oversized bodies', async () => {
    const put = await proxyToPostHog(new Request('https://app.corda.xyz/ingest/e/', { method: 'PUT', body: 'x' }), 'e/');
    expect(put.status).toBe(405);
    const big = await proxyToPostHog(
      new Request('https://app.corda.xyz/ingest/e/', {
        method: 'POST',
        body: 'x',
        headers: { 'content-length': '5000000' },
      }),
      'e/'
    );
    expect(big.status).toBe(413);
  });
});
