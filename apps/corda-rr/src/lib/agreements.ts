/* ══════════════════════════════════════════════════════════════
   LEGAL AGREEMENTS
   ------------------------------------------------------------
   Single source of truth for the agreement a user must sign.

   Before sign-in, acceptance lives in this browser's `localStorage`.
   After sign-in it lives in the investor records: written by the
   investor-backend's `POST /v1/auth/accept-agreement` (called directly
   with the user's Privy access token) and read back from
   `GET /v1/auth/me`, so it survives across devices and browsers.
   Keep the versions in lockstep with the backend's `routes/agreements.rs`.
   ══════════════════════════════════════════════════════════════ */

import type { InvestorProfile } from '@/lib/investor-records';

export type AgreementKey = 'terms';

/** Bump a version to force every user to re-sign that agreement. */
export const AGREEMENT_VERSIONS: Record<AgreementKey, string> = {
  terms: '2.0',
};

/** Keys of the persisted `corda_agreements` browser copy. */
export const LOCAL_KEYS = {
  terms: { at: 'termsAcceptedAt', version: 'termsVersion' },
} as const satisfies Record<AgreementKey, { at: string; version: string }>;

/** The browser copy. The `*AcceptedAt` stamp is Unix seconds; the
 *  `*Version` is a string. */
export type LocalAgreements = Partial<Record<(typeof LOCAL_KEYS)[AgreementKey]['at'] | (typeof LOCAL_KEYS)[AgreementKey]['version'], string | number>>;

/** True when `local` records acceptance of `agreement` at the
 *  current version. A version bump makes this false again. */
export function hasAccepted(agreement: AgreementKey, local: LocalAgreements | undefined | null): boolean {
  if (!local) return false;

  const keys = LOCAL_KEYS[agreement];
  return !!local[keys.at] && String(local[keys.version]) === AGREEMENT_VERSIONS[agreement];
}

/** True when the investor record holds acceptance at the current version. */
export function profileHasAccepted(agreement: AgreementKey, profile: InvestorProfile | null): boolean {
  return agreement === 'terms' && profile?.terms?.version === AGREEMENT_VERSIONS.terms;
}

/** Builds the browser-copy patch for a freshly-signed agreement.
 *  `at` is Unix seconds. */
export function acceptancePatch(agreement: AgreementKey, at: number): Record<string, string | number> {
  const keys = LOCAL_KEYS[agreement];
  return { [keys.at]: at, [keys.version]: AGREEMENT_VERSIONS[agreement] };
}
