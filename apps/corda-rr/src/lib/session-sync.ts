/* ══════════════════════════════════════════════════════════════
   SESSION COOKIE SYNC (browser)
   ------------------------------------------------------------
   Keeps the server's session cookie in step with the Privy
   session held in browser storage. See app-session.server.ts.
   ══════════════════════════════════════════════════════════════ */

const SESSION_ENDPOINT = '/api/auth/session';

/** Renew this long before the cookie expires, so a navigation never lands in the gap. */
const RENEW_LEAD_MS = 60_000;
/** Bounds on the wait between renewals. */
const MIN_RENEW_MS = 30_000;
const MAX_RENEW_MS = 5 * 60_000;

/** A hung token refresh or request must fail, or sign-in waits on it forever. */
const SYNC_TIMEOUT_MS = 10_000;

/** The request in flight, shared by every caller until it settles. */
let inFlight: Promise<number | null> | null = null;

/**
 * Mints (or renews) the session cookie from the current Privy access token. Returns the cookie's
 * expiry in seconds since the epoch, or null when there is no token or the server refused it.
 *
 * Callers share one request: the sign-in page and SessionCookieSync both sync right after
 * sign-in, and a refused request clears the cookie, so two in parallel could clear the cookie
 * the other one just set.
 */
export function syncSessionCookie(getAccessToken: () => Promise<string | null>): Promise<number | null> {
  if (inFlight) return inFlight;
  const run = postSessionCookie(getAccessToken);
  inFlight = run;
  const clear = () => {
    if (inFlight === run) inFlight = null;
  };
  run.then(clear, clear);
  return run;
}

async function postSessionCookie(getAccessToken: () => Promise<string | null>): Promise<number | null> {
  const token = await withTimeout(getAccessToken(), SYNC_TIMEOUT_MS);
  if (!token) return null;
  const res = await fetch(SESSION_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
    signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { exp?: unknown } | null;
  return typeof body?.exp === 'number' ? body.exp : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Best-effort: a failure leaves a cookie that still expires with its token. */
export async function clearSessionCookie(): Promise<void> {
  try {
    await fetch(SESSION_ENDPOINT, { method: 'DELETE', credentials: 'same-origin' });
  } catch {
    /* offline — the cookie still expires on its own */
  }
}

/** How long to wait before renewing a cookie that expires at `exp` (seconds since the epoch). */
export function renewDelayMs(exp: number | null, now: number = Date.now()): number {
  if (exp === null) return MIN_RENEW_MS;
  const untilRenew = exp * 1000 - now - RENEW_LEAD_MS;
  return Math.min(MAX_RENEW_MS, Math.max(MIN_RENEW_MS, untilRenew));
}
