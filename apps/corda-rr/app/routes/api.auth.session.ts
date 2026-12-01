import type { Route } from './+types/api.auth.session';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, requirePrivyAccessToken } from '@/lib/privy-session.server';
import { clearedSessionCookie, sessionCookie } from '@/lib/app-session.server';

/**
 * Exchanges the caller's Privy access token for the app session cookie that protected loaders
 * check (see src/lib/app-session.server.ts).
 *
 *   POST   — Bearer access token in; HttpOnly session cookie out, expiring with the token.
 *            Called after sign-in and again each time Privy refreshes the token.
 *   DELETE — clears the cookie on sign-out.
 *
 * The token is only accepted from the Authorization header, so a cross-site form cannot mint a
 * session, and a cross-site fetch carrying the header is stopped at CORS preflight.
 */
export async function action({ request }: Route.ActionArgs) {
  if (request.method === 'DELETE') {
    return new Response(null, {
      status: 204,
      headers: { 'Set-Cookie': clearedSessionCookie() },
    });
  }
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  let verified;
  try {
    verified = await requirePrivyAccessToken(request);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[auth-session] ${error.code}: ${error.message}`);
      // A rejected token also ends any session the browser still holds.
      return Response.json({ error: error.code }, { status: error.status, headers: { 'Set-Cookie': clearedSessionCookie() } });
    }
    return apiError('session_failed', 500, 'auth-session', error);
  }

  return Response.json({ ok: true, exp: verified.exp }, { headers: { 'Set-Cookie': await sessionCookie(verified) } });
}
