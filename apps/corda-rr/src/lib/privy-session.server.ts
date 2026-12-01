import { createRemoteJWKSet, jwtVerify } from 'jose';

import { investorBackendEndpoint } from '@/lib/investor-backend';

/**
 * Resolves who the caller is from their Privy access token, and which Solana wallets they own.
 *
 * A wallet address is an identifier, not a credential — anyone can name one. Routes that return an
 * investor's own data must check the address against the wallets the token's account links.
 *
 * Server-only; the `.server` suffix makes Vite refuse the import from browser code.
 */

const PRIVY_ISSUER = 'privy.io';

/** Overridable for tests and staging, matching investor-backend's `PRIVY_API_BASE_URL`. */
function privyBaseUrl(): string {
  return (process.env.PRIVY_API_BASE_URL ?? 'https://auth.privy.io').replace(/\/+$/, '');
}

/** Resolved once; the app id does not change under a running pod. */
let cachedAppId: string | null = null;

/**
 * The app id doubles as the token's audience.
 *
 * `PUBLIC_PRIVY_APP_ID` is only set in the ci and local values files — the devnet charts leave it
 * unset and the app reads it from investor-backend `/v1/config` instead (see root.tsx). Resolving
 * it only from the env would reject every request on those environments.
 */
export async function privyAppId(): Promise<string> {
  if (cachedAppId) return cachedAppId;

  const runtime = typeof process !== 'undefined' ? process.env?.PUBLIC_PRIVY_APP_ID : undefined;
  const fromEnv = (runtime ?? import.meta.env.PUBLIC_PRIVY_APP_ID ?? '').trim();
  if (fromEnv) {
    cachedAppId = fromEnv;
    return fromEnv;
  }

  try {
    const res = await fetch(investorBackendEndpoint('/v1/config'), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return '';
    const config = (await res.json()) as {
      privy?: { appId?: string | null };
    } | null;
    const appId = config?.privy?.appId?.trim() ?? '';
    // Only a success is cached, so a backend that was briefly down does not wedge the pod.
    if (appId) cachedAppId = appId;
    return appId;
  } catch {
    return '';
  }
}

export class PrivySessionError extends Error {
  constructor(
    readonly code: 'privy_unconfigured' | 'missing_session' | 'invalid_session' | 'wallets_unavailable' | 'not_your_wallet',
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'PrivySessionError';
  }
}

/**
 * Cached across requests — `jose` refetches on an unknown `kid` and rate-limits itself, so key
 * rotation is handled without us tracking it. Keyed by app id so a config change rebuilds it.
 */
let jwks: { appId: string; get: ReturnType<typeof createRemoteJWKSet> } | null = null;

function jwkSet(appId: string) {
  if (jwks?.appId !== appId) {
    jwks = {
      appId,
      get: createRemoteJWKSet(new URL(`${privyBaseUrl()}/api/v1/apps/${appId}/jwks.json`)),
    };
  }
  return jwks.get;
}

/** The activity hooks poll every few seconds; linked accounts change far less often than that. */
const ACCOUNTS_TTL_MS = 30_000;
type LinkedAccounts = { wallets: string[]; email: string | null };
const accountCache = new Map<string, { accounts: LinkedAccounts; expires: number }>();

/** Linked accounts need the Privy app secret, which only investor-backend holds. */
async function linkedAccounts(did: string, authorization: string): Promise<LinkedAccounts> {
  const cached = accountCache.get(did);
  if (cached && cached.expires > Date.now()) return cached.accounts;

  let res: Response;
  try {
    res = await fetch(investorBackendEndpoint('/v1/auth/wallets'), {
      headers: { accept: 'application/json', authorization },
      signal: AbortSignal.timeout(5000),
    });
  } catch (cause) {
    throw new PrivySessionError('wallets_unavailable', 502, `wallet lookup failed: ${String(cause)}`);
  }
  if (res.status === 401) {
    throw new PrivySessionError('invalid_session', 401, 'investor-backend rejected the access token');
  }
  if (!res.ok) {
    throw new PrivySessionError('wallets_unavailable', 502, `wallet lookup returned ${res.status}`);
  }

  const body = (await res.json().catch(() => null)) as { did?: string; wallets?: unknown; email?: unknown } | null;
  if (body?.did !== did || !Array.isArray(body.wallets)) {
    throw new PrivySessionError('wallets_unavailable', 502, 'wallet lookup returned an unexpected body');
  }
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const accounts: LinkedAccounts = {
    wallets: body.wallets.filter((w): w is string => typeof w === 'string'),
    email: email || null,
  };
  accountCache.set(did, { accounts, expires: Date.now() + ACCOUNTS_TTL_MS });
  return accounts;
}

export async function privyEmail(did: string, authorization: string): Promise<string | null> {
  return (await linkedAccounts(did, authorization)).email;
}

/**
 * The caller's DID, having checked they own `investor`.
 *
 * The check is the point of the module: without it the address is just a string the caller chose.
 */
export async function requireWalletOwner(request: Request, investor: string): Promise<string> {
  const did = await requirePrivyDid(request);
  const { wallets } = await linkedAccounts(did, request.headers.get('authorization') ?? '');
  if (!wallets.includes(investor)) {
    throw new PrivySessionError('not_your_wallet', 403, `session does not own ${investor}`);
  }
  return did;
}

/** Access tokens arrive in the header only; the identity-token cookie is a separate credential. */
function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const [scheme, ...rest] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const token = rest.join(' ').trim();
  return token || null;
}

/**
 * The caller's DID from their Privy **access** token.
 *
 * Throws rather than returning null when Privy is unconfigured: a route that mints a credential
 * has to fail closed, or switching the config off silently restores the bypass this exists to
 * close.
 */
export async function requirePrivyDid(request: Request): Promise<string> {
  return (await requirePrivyAccessToken(request)).did;
}

/** The verified access token's subject and expiry (seconds since the epoch). */
export type VerifiedAccessToken = { did: string; exp: number };

/** As `requirePrivyDid`, also returning when the token expires. */
export async function requirePrivyAccessToken(request: Request): Promise<VerifiedAccessToken> {
  const appId = await privyAppId();
  if (!appId) {
    throw new PrivySessionError('privy_unconfigured', 503, 'no Privy app id from PUBLIC_PRIVY_APP_ID or investor-backend /v1/config');
  }

  const token = bearerToken(request);
  if (!token) {
    throw new PrivySessionError('missing_session', 401, 'no Privy access token on the request');
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(token, jwkSet(appId), {
      issuer: PRIVY_ISSUER,
      audience: appId,
    }));
  } catch (cause) {
    throw new PrivySessionError('invalid_session', 401, `Privy access token did not verify: ${String(cause)}`);
  }

  const did = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  if (!did) {
    throw new PrivySessionError('invalid_session', 401, 'Privy access token has no subject');
  }
  // jwtVerify has already rejected an expired token; a token without `exp` never expires, which
  // a session cookie must not inherit.
  if (typeof payload.exp !== 'number') {
    throw new PrivySessionError('invalid_session', 401, 'Privy access token has no expiry');
  }
  return { did, exp: payload.exp };
}
