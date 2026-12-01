// @vitest-environment node
// Server module: jsdom's Uint8Array is a different realm, which trips jose's instanceof checks.

import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type KeyLike, SignJWT, exportJWK, generateKeyPair } from 'jose';

import { PrivySessionError, privyEmail, requirePrivyDid, requireWalletOwner } from '@/lib/privy-session.server';

const APP_ID = 'test-app-id';
const KID = 'test-kid';
const MINE = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const THEIRS = '3n1mHqU8FZ9pQwVYbYFbJdKcQnW5cX8vG2sT7yRkLmNp';

let signingKey: KeyLike;
let server: Server;

/** A real local JWKS endpoint: jose's node build fetches over http directly, so a `fetch` stub
 *  would never see it — and this way the ES256 verification under test is the real one. */
/** Linked wallets and email the stub investor-backend reports, by DID. */
const linked: Record<string, string[]> = {};
const emails: Record<string, string | undefined> = {};
let walletLookups = 0;

async function startJwksServer(jwk: Record<string, unknown>): Promise<string> {
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/auth/wallets') {
      walletLookups += 1;
      const [, jwt] = (req.headers.authorization ?? '').split(' ');
      const sub = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).sub;
      res.end(JSON.stringify({ did: sub, wallets: linked[sub] ?? [], email: emails[sub] ?? null }));
      return;
    }
    res.end(JSON.stringify({ keys: [{ ...jwk, kid: KID, alg: 'ES256', use: 'sig' }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

type Claims = {
  sub?: string;
  aud?: string;
  iss?: string;
  expiresAt?: number | string;
};

async function token(claims: Claims = {}) {
  let jwt = new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: KID })
    .setIssuer(claims.iss ?? 'privy.io')
    .setAudience(claims.aud ?? APP_ID)
    .setIssuedAt()
    .setExpirationTime(claims.expiresAt ?? '1h');
  if (claims.sub !== undefined) jwt = jwt.setSubject(claims.sub);
  return jwt.sign(signingKey);
}

async function authorized(claims: Claims = {}) {
  const jwt = await token({ sub: 'did:privy:alice', ...claims });
  return new Request('http://localhost/api/investor-deposits?investor=' + MINE, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
}

async function codeFor(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof PrivySessionError) return error.code;
    throw error;
  }
  throw new Error('expected a PrivySessionError');
}

describe('privy session', () => {
  beforeAll(async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    signingKey = pair.privateKey;
    const base = await startJwksServer(await exportJWK(pair.publicKey));
    process.env.PRIVY_API_BASE_URL = base;
    process.env.INVESTOR_BACKEND_URL = base;
    process.env.PUBLIC_PRIVY_APP_ID = APP_ID;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.PUBLIC_PRIVY_APP_ID;
    delete process.env.PRIVY_API_BASE_URL;
    delete process.env.INVESTOR_BACKEND_URL;
  });

  it('allows a wallet the account links', async () => {
    linked['did:privy:alice'] = [MINE];
    await expect(requireWalletOwner(await authorized(), MINE)).resolves.toBe('did:privy:alice');
  });

  /** The finding itself: asking for someone else's wallet. */
  it('refuses a wallet the account does not link', async () => {
    linked['did:privy:bob'] = [MINE];
    const request = await authorized({ sub: 'did:privy:bob' });
    expect(await codeFor(requireWalletOwner(request, THEIRS))).toBe('not_your_wallet');
  });

  it('rejects a request with no token at all', async () => {
    const bare = new Request('http://localhost/api/investor-deposits?investor=' + MINE);
    expect(await codeFor(requireWalletOwner(bare, MINE))).toBe('missing_session');
  });

  /** The unsigned token is the cheapest forgery; it must fail before any wallet lookup. */
  it('rejects an unsigned token naming the victim', async () => {
    const before = walletLookups;
    const header = Buffer.from(JSON.stringify({ alg: 'none', kid: KID })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'did:privy:victim', iss: 'privy.io', aud: APP_ID })).toString('base64url');
    const forged = new Request('http://localhost/api/investor-deposits?investor=' + THEIRS, {
      headers: { Authorization: `Bearer ${header}.${body}.` },
    });
    expect(await codeFor(requireWalletOwner(forged, THEIRS))).toBe('invalid_session');
    expect(walletLookups).toBe(before);
  });

  it('rejects a token for another Privy app', async () => {
    const request = await authorized({ aud: 'other-app' });
    expect(await codeFor(requireWalletOwner(request, MINE))).toBe('invalid_session');
  });

  it('rejects an expired token', async () => {
    const request = await authorized({ expiresAt: Math.floor(Date.now() / 1000) - 3600 });
    expect(await codeFor(requireWalletOwner(request, MINE))).toBe('invalid_session');
  });

  /** The hooks poll every few seconds; one lookup per DID per TTL is the budget. */
  it('caches linked wallets per account', async () => {
    linked['did:privy:carol'] = [MINE];
    const before = walletLookups;
    for (let i = 0; i < 3; i += 1) {
      await requireWalletOwner(await authorized({ sub: 'did:privy:carol' }), MINE);
    }
    expect(walletLookups - before).toBe(1);
  });

  describe('privyEmail', () => {
    it('returns the email investor-backend reports', async () => {
      emails['did:privy:dave'] = 'dave@example.com';
      const jwt = await token({ sub: 'did:privy:dave' });
      expect(await privyEmail('did:privy:dave', `Bearer ${jwt}`)).toBe('dave@example.com');
    });

    it('returns null for an account with none', async () => {
      const jwt = await token({ sub: 'did:privy:erin' });
      expect(await privyEmail('did:privy:erin', `Bearer ${jwt}`)).toBeNull();
    });

    it('shares the wallet lookup rather than adding one', async () => {
      linked['did:privy:frank'] = [MINE];
      emails['did:privy:frank'] = 'frank@example.com';
      const before = walletLookups;
      const jwt = await token({ sub: 'did:privy:frank' });
      await requireWalletOwner(await authorized({ sub: 'did:privy:frank' }), MINE);
      expect(await privyEmail('did:privy:frank', `Bearer ${jwt}`)).toBe('frank@example.com');
      expect(walletLookups - before).toBe(1);
    });
  });

  /** Halborn FIND-007: the KYC route takes the DID from the access token, not the query string. */
  describe('requirePrivyDid', () => {
    const get = (headers: Record<string, string> = {}) => new Request('http://localhost/api/kyc/token', { headers });

    it('returns the DID from the token subject', async () => {
      const request = await authorized({ sub: 'did:privy:alice' });
      expect(await requirePrivyDid(request)).toBe('did:privy:alice');
    });

    it('rejects a request with no Authorization header', async () => {
      expect(await codeFor(requirePrivyDid(get()))).toBe('missing_session');
    });

    it('rejects a non-bearer Authorization header', async () => {
      expect(await codeFor(requirePrivyDid(get({ Authorization: 'Basic abc' })))).toBe('missing_session');
    });

    it('rejects a token that is not a JWT', async () => {
      expect(await codeFor(requirePrivyDid(get({ Authorization: 'Bearer nope' })))).toBe('invalid_session');
    });

    it('rejects a token issued for a different audience', async () => {
      const request = await authorized({ aud: 'someone-elses-app' });
      expect(await codeFor(requirePrivyDid(request))).toBe('invalid_session');
    });

    it('rejects a token from a different issuer', async () => {
      const request = await authorized({ iss: 'evil.example' });
      expect(await codeFor(requirePrivyDid(request))).toBe('invalid_session');
    });

    it('rejects an expired token', async () => {
      const request = await authorized({ expiresAt: Math.floor(Date.now() / 1000) - 3600 });
      expect(await codeFor(requirePrivyDid(request))).toBe('invalid_session');
    });

    /** An unsigned token is the cheapest forgery, and the one a naive decode would accept. */
    it("rejects an unsigned token carrying the victim's DID", async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', kid: KID })).toString('base64url');
      const body = Buffer.from(JSON.stringify({ sub: 'did:privy:victim', iss: 'privy.io', aud: APP_ID })).toString('base64url');
      expect(await codeFor(requirePrivyDid(get({ Authorization: `Bearer ${header}.${body}.` })))).toBe('invalid_session');
    });

    it('rejects a token with no subject', async () => {
      const request = get({ Authorization: `Bearer ${await token({})}` });
      expect(await codeFor(requirePrivyDid(request))).toBe('invalid_session');
    });

    /** The signature binds the DID; a string sent alongside it does not. */
    it('ignores a did supplied in the query string', async () => {
      const request = new Request('http://localhost/api/kyc/token?did=did%3Aprivy%3Avictim', {
        headers: { Authorization: `Bearer ${await token({ sub: 'did:privy:alice' })}` },
      });
      expect(await requirePrivyDid(request)).toBe('did:privy:alice');
    });

    /** Fails closed: with no app id from either source nothing gets through unauthenticated,
     *  which is how the original bypass would come back. Needs a fresh module because the
     *  resolved app id is cached for the life of the process. */
    it('rejects everything when no app id can be resolved', async () => {
      const env = { ...process.env };
      delete process.env.PUBLIC_PRIVY_APP_ID;
      delete process.env.INVESTOR_BACKEND_URL;
      delete process.env.PUBLIC_INVESTOR_BACKEND_URL;
      vi.resetModules();
      try {
        const fresh = await import('@/lib/privy-session.server');
        const request = await authorized({ sub: 'did:privy:alice' });
        await expect(fresh.requirePrivyDid(request)).rejects.toMatchObject({
          code: 'privy_unconfigured',
        });
      } finally {
        Object.assign(process.env, env);
        vi.resetModules();
      }
    });
  });
});
