/* ══════════════════════════════════════════════════════════════
   SESSION STATE
   ------------------------------------------------------------
   Single source of truth for the gating state that the client
   reads via /api/session and the SessionProvider hydrates from
   cookies during SSR.
   ══════════════════════════════════════════════════════════════ */

import { COOKIE_NAMES, verifyPayload, type TermsPayload } from '@/lib/session-cookies';

// KYC is not part of the cookie session: approval is a vault_access row in the
// investor records, written by the curator webhook and read through the
// investor profile. See src/lib/investor-records.ts.
export type SessionState = {
  termsAccepted: boolean;
};

export const EMPTY_SESSION: SessionState = {
  termsAccepted: false,
};

type CookieReader = {
  get(name: string): { value: string } | undefined;
};

/**
 * Hydrate SessionState from a Next.js cookie store. Used by the root
 * layout (Server Component) and by GET /api/session.
 */
export async function readSessionFromCookies(cookies: CookieReader): Promise<SessionState> {
  const termsRaw = cookies.get(COOKIE_NAMES.terms)?.value;

  const terms = await verifyPayload<TermsPayload>(termsRaw);
  const termsAccepted = !!terms;

  return { termsAccepted };
}
