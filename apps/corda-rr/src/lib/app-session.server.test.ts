// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signPayload } from '@/lib/session-cookies';

const privyAppId = vi.fn<() => Promise<string>>();
vi.mock('@/lib/privy-session.server', () => ({ privyAppId: () => privyAppId() }));

const { readAppSession, requireAppSession, sessionCookie, clearedSessionCookie } = await import('@/lib/app-session.server');

const nowSec = () => Math.floor(Date.now() / 1000);

function requestWith(cookie?: string, url = 'http://localhost/portfolio?type=deposit') {
  return new Request(url, { headers: cookie ? { cookie } : {} });
}

async function cookieFor(payload: unknown) {
  return `corda_session=${await signPayload(payload)}`;
}

async function redirectOf(run: Promise<unknown>): Promise<Response> {
  try {
    await run;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
  throw new Error('expected a thrown Response');
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'test-secret-at-least-16');
  privyAppId.mockResolvedValue('app-id');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readAppSession', () => {
  it('reads a signed, unexpired session', async () => {
    const session = { did: 'did:privy:alice', exp: nowSec() + 600 };
    await expect(readAppSession(requestWith(await cookieFor(session)))).resolves.toEqual(session);
  });

  it('rejects an expired session', async () => {
    const cookie = await cookieFor({ did: 'did:privy:alice', exp: nowSec() - 1 });
    await expect(readAppSession(requestWith(cookie))).resolves.toBeNull();
  });

  it('rejects a forged session', async () => {
    const real = await cookieFor({ did: 'did:privy:alice', exp: nowSec() + 600 });
    const body = Buffer.from(JSON.stringify({ did: 'did:privy:mallory', exp: nowSec() + 600 })).toString('base64url');
    const forged = `corda_session=${body}.${real.split('.')[1]}`;
    await expect(readAppSession(requestWith(forged))).resolves.toBeNull();
  });
});

describe('requireAppSession', () => {
  it('lets a signed-in request through', async () => {
    const session = { did: 'did:privy:alice', exp: nowSec() + 600 };
    await expect(requireAppSession(requestWith(await cookieFor(session)))).resolves.toEqual(session);
  });

  it('redirects to /login, returning to the requested page', async () => {
    const response = await redirectOf(requireAppSession(requestWith()));
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/login?redirectTo=%2Fportfolio%3Ftype%3Ddeposit');
  });

  it('stands aside without Privy outside production', async () => {
    privyAppId.mockResolvedValue('');
    vi.stubEnv('NODE_ENV', 'test');
    await expect(requireAppSession(requestWith())).resolves.toBeNull();
  });

  it('fails closed without Privy in production', async () => {
    privyAppId.mockResolvedValue('');
    vi.stubEnv('NODE_ENV', 'production');
    const response = await redirectOf(requireAppSession(requestWith()));
    expect(response.status).toBe(503);
  });
});

describe('session cookies', () => {
  it('expire with the access token', async () => {
    const header = await sessionCookie({ did: 'did:privy:alice', exp: nowSec() + 600 });
    expect(header).toMatch(/^corda_session=[^;]+; Path=\/; Max-Age=(599|600); SameSite=Lax; HttpOnly/);
  });

  it('are removed on sign-out', () => {
    expect(clearedSessionCookie()).toMatch(/^corda_session=; Path=\/; Max-Age=0;/);
  });
});
