/* ══════════════════════════════════════════════════════════════
   APP SESSION
   ------------------------------------------------------------
   Privy keeps its session in browser storage, which the server
   never sees. So that protected pages are never rendered for a
   visitor who is not signed in, the browser exchanges its Privy
   access token for this signed HttpOnly cookie (POST
   /api/auth/session), and protected loaders check the cookie
   before they load or render anything.

   The cookie expires with the access token it was minted from;
   the browser renews it as Privy refreshes the token, and clears
   it on sign-out.

   Server-only; the `.server` suffix makes Vite refuse the import
   from browser code.
   ══════════════════════════════════════════════════════════════ */

import { redirect } from 'react-router';
import { cookieReaderFromHeader, serializeCookie } from '~/lib/cookie-headers';
import { privyAppId } from '@/lib/privy-session.server';
import { COOKIE_NAMES, signPayload, verifyPayload, type SessionPayload } from '@/lib/session-cookies';
import { addRedirectParamToGatePath } from '@/lib/redirect-to';

export function isProductionRuntime(): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  return import.meta.env.PROD;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** The session the request's cookie carries, or null when it is missing, forged or expired. */
export async function readAppSession(request: Request): Promise<SessionPayload | null> {
  const raw = cookieReaderFromHeader(request.headers.get('cookie')).get(COOKIE_NAMES.session)?.value;
  const session = await verifyPayload<SessionPayload>(raw);
  if (!session || typeof session.did !== 'string' || !session.did) return null;
  if (typeof session.exp !== 'number' || session.exp <= nowSec()) return null;
  return session;
}

/**
 * Run first in every protected loader: the signed-in session, or a redirect to /login that
 * returns here afterwards.
 *
 * Without Privy (local dev on the mock providers) nobody can sign in, so the guard stands aside —
 * but only outside production, where a missing Privy config fails closed instead.
 */
export async function requireAppSession(request: Request): Promise<SessionPayload | null> {
  if (!(await privyAppId())) {
    if (isProductionRuntime()) {
      throw new Response('Sign-in is unavailable', { status: 503 });
    }
    return null;
  }
  const session = await readAppSession(request);
  if (session) return session;
  const url = new URL(request.url);
  throw redirect(addRedirectParamToGatePath('/login', `${url.pathname}${url.search}`));
}

/** Set-Cookie for a session that lasts as long as the access token it came from. */
export async function sessionCookie(session: SessionPayload): Promise<string> {
  const maxAge = Math.max(0, session.exp - nowSec());
  return serializeCookie(COOKIE_NAMES.session, await signPayload(session), maxAge);
}

/** Set-Cookie that removes the session. */
export function clearedSessionCookie(): string {
  return serializeCookie(COOKIE_NAMES.session, '', 0);
}
