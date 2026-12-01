/* ══════════════════════════════════════════════════════════════
   SIGN-OUT
   ------------------------------------------------------------
   Ends a session from the browser and leaves. The terms-declined
   screen uses it twice: "Back to Corda.xyz" takes the default
   destination, "Sign in again" passes /login.

   Nothing is recorded about the decline: terms acceptance is
   simply never written (to the browser or the investor record),
   so the next visit shows the terms again and can accept.

   Every step is best-effort: a failed teardown must never strand
   the investor on a dead-end screen, so failures are reported and
   the departure still happens.
   ══════════════════════════════════════════════════════════════ */

import * as Sentry from '@sentry/react-router';
import { clearBrowserSessionState } from '@/lib/browser-session';
import { siteHomeUrl } from '@/lib/legal-config';

export type SignOutAndLeaveOptions = {
  /** Tears down the Privy session and wallet connection. */
  signOut?: () => Promise<void>;
  /** Where to go. Defaults to Corda's public site. */
  to?: string;
  /** Injection seam for tests; defaults to a full document navigation. */
  leave?: (url: string) => void;
};

export async function signOutAndLeave({ signOut, to, leave = (url) => window.location.replace(url) }: SignOutAndLeaveOptions = {}): Promise<void> {
  try {
    await signOut?.();
  } catch (error) {
    Sentry.captureException(error);
  }

  clearBrowserSessionState();

  // A document navigation, not a client-side one: the session is gone, and
  // the destination may be a different site.
  leave(to ?? siteHomeUrl());
}
