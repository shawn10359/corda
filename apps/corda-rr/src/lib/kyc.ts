import { publicInvestorBackendEndpoint } from '@/lib/investor-backend';
import { runtimeEnv } from '@/lib/runtime-env';

/** Dev/demo-only KYC bypass. Resolved at runtime from window.ENV (set via the
 *  chart's config.publicKycMock — on for local/CI where Sumsub and the curator
 *  whitelist webhook don't run), falling back to the build-time value only for
 *  `npm run dev`. Unset in published images, so KYC is enforced by default. */
export const KYC_MOCK = (runtimeEnv('PUBLIC_KYC_MOCK') ?? import.meta.env.PUBLIC_KYC_MOCK) === '1';

export type KycSubjectType = 'individual' | 'company';

export const KYC_SUBJECT_TYPES: readonly KycSubjectType[] = ['individual', 'company'];

/** How long a Sumsub WebSDK token lives. Renewing mid-session makes the WebSDK
 *  restart the current step and drop unsaved input (PROT-4226). */
export const SUMSUB_TOKEN_TTL_SECONDS = 3600;

const COMPANY_MARKER = 'company';

export function parseKycSubjectType(value: unknown): KycSubjectType | null {
  return value === 'individual' || value === COMPANY_MARKER ? value : null;
}

/** Sumsub fixes an applicant's entity type at creation, so a business is a
 *  separate applicant. Individuals keep the original form or every applicant
 *  predating business verification stops resolving. Lockstep with the curator
 *  backend's `parse_external_user_id`. */
export function sumsubExternalUserId(did: string, vault: string, subject: KycSubjectType): string {
  return subject === COMPANY_MARKER ? `${did}-${COMPANY_MARKER}-${vault}` : `${did}-${vault}`;
}

/** Via investor-backend, which records it against the token's DID. */
export async function recordKycSubjectType(subjectType: KycSubjectType, accessToken: string, backendUrl: string | null | undefined): Promise<void> {
  const res = await fetch(publicInvestorBackendEndpoint('/v1/kyc/subject-type', backendUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ subjectType }),
  });
  if (!res.ok) {
    throw new Error(`Failed to record verification type (${res.status})`);
  }
}
