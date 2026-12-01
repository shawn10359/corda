import { afterEach, describe, expect, it, vi } from 'vitest';
import { renewDelayMs, syncSessionCookie } from '@/lib/session-sync';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('renewDelayMs', () => {
  const now = 1_000_000_000_000;

  it('renews a minute before the cookie expires', () => {
    expect(renewDelayMs(now / 1000 + 180, now)).toBe(120_000);
  });

  it('checks again within five minutes of a long-lived token', () => {
    expect(renewDelayMs(now / 1000 + 3600, now)).toBe(300_000);
  });

  it('retries soon when there is no cookie or it is about to expire', () => {
    expect(renewDelayMs(null, now)).toBe(30_000);
    expect(renewDelayMs(now / 1000 + 10, now)).toBe(30_000);
  });
});

describe('syncSessionCookie', () => {
  it('sends the access token and returns the cookie expiry', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, exp: 123 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(syncSessionCookie(async () => 'tok')).resolves.toBe(123);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/session',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer tok' },
      })
    );
  });

  it('does not call the server without a token', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(syncSessionCookie(async () => null)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns null when the server refuses the token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'invalid_session' }, { status: 401 }))
    );

    await expect(syncSessionCookie(async () => 'tok')).resolves.toBeNull();
  });

  it('shares one request between callers that sync at the same time', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, exp: 123 }));
    vi.stubGlobal('fetch', fetchMock);

    const both = await Promise.all([syncSessionCookie(async () => 'tok'), syncSessionCookie(async () => 'tok')]);
    expect(both).toEqual([123, 123]);
    expect(fetchMock).toHaveBeenCalledOnce();

    await syncSessionCookie(async () => 'tok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up on an access token that never arrives', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const sync = syncSessionCookie(() => new Promise<string | null>(() => {}));
    const outcome = expect(sync).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the request with a timeout', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, exp: 123 }));
    vi.stubGlobal('fetch', fetchMock);

    await syncSessionCookie(async () => 'tok');
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
});
