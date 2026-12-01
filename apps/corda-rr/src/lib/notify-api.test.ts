import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTIFY_CONSENT_VERSION, notifySiteKey, submitNotify, type NotifyRequest } from '@/lib/notify-api';
import { RUNTIME_ENV_KEYS } from '@/lib/runtime-env';

const BACKEND = 'https://investor.example';

const REQUEST: NotifyRequest = {
  email: 'jane@example.com',
  vaultId: 'tbills',
  captchaToken: 'token',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response | Error) {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('submitNotify', () => {
  it('POSTs the email to investor-backend in a JSON body, never in the URL', async () => {
    const fetchMock = stubFetch(new Response(null, { status: 202 }));
    await expect(submitNotify(REQUEST, `${BACKEND}/`)).resolves.toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BACKEND}/v1/notify`);
    expect(url).not.toContain('jane');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      ...REQUEST,
      consentVersion: NOTIFY_CONSENT_VERSION,
    });
  });

  it.each([
    [400, { error: 'invalid_email' }, 'invalid_email'],
    [400, { error: 'invalid_vault' }, 'invalid_vault'],
    [400, { error: 'captcha_failed' }, 'captcha_failed'],
    [400, { error: 'invalid_request' }, 'invalid_request'],
    [400, { error: 'bad_request' }, 'invalid_request'],
    [413, {}, 'network'],
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [502, { error: 'turnstile_upstream' }, 'unavailable'],
    [503, { error: 'notify_unconfigured' }, 'unavailable'],
    [500, {}, 'network'],
  ])('maps %i %j to %s', async (status, body, error) => {
    stubFetch(Response.json(body, { status }));
    await expect(submitNotify(REQUEST, BACKEND)).resolves.toEqual({ ok: false, error });
  });

  it('reports a network failure', async () => {
    stubFetch(new TypeError('offline'));
    await expect(submitNotify(REQUEST, BACKEND)).resolves.toEqual({ ok: false, error: 'network' });
  });

  // Deployed environments set no PUBLIC_INVESTOR_BACKEND_URL: investor-backend serves /v1 on the
  // page's own hostname.
  it.each([undefined, null, '', '  '])('posts to the same-origin /v1/notify when the backend URL is %j', async (url) => {
    const fetchMock = stubFetch(new Response(null, { status: 202 }));
    await expect(submitNotify(REQUEST, url)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith('/v1/notify', expect.objectContaining({ method: 'POST' }));
  });
});

describe('notifySiteKey', () => {
  afterEach(() => {
    delete window.ENV;
  });

  it('is the configured site key when signups are enabled', () => {
    window.ENV = { PUBLIC_NOTIFY_ENABLED: '1', PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAA' };
    expect(notifySiteKey()).toBe('0x4AAAA');
  });

  it.each([undefined, '', '0', 'true', 'yes'])('is null when the flag is %j', (flag) => {
    window.ENV = { PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAA', ...(flag === undefined ? {} : { PUBLIC_NOTIFY_ENABLED: flag }) };
    expect(notifySiteKey()).toBeNull();
  });

  it('is null without a site key rather than falling back to the test key', () => {
    window.ENV = { PUBLIC_NOTIFY_ENABLED: '1' };
    expect(notifySiteKey()).toBeNull();
    window.ENV = { PUBLIC_NOTIFY_ENABLED: '1', PUBLIC_TURNSTILE_SITE_KEY: '  ' };
    expect(notifySiteKey()).toBeNull();
  });

  it('reaches the browser', () => {
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_NOTIFY_ENABLED');
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_TURNSTILE_SITE_KEY');
  });
});
