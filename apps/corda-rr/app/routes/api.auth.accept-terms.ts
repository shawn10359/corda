import type { Route } from './+types/api.auth.accept-terms';
import { COOKIE_NAMES, COOKIE_TTL, signPayload, type TermsPayload } from '@/lib/session-cookies';
import { serializeCookie } from '~/lib/cookie-headers';

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const payload: TermsPayload = { at: new Date().toISOString() };
  const signed = await signPayload(payload);
  return Response.json(
    { ok: true },
    {
      headers: {
        'Set-Cookie': serializeCookie(COOKIE_NAMES.terms, signed, COOKIE_TTL.terms),
      },
    }
  );
}
