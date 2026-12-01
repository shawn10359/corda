import { publicInvestorBackendEndpoint } from '@/lib/investor-backend';
import { parseKycSubjectType, type KycSubjectType } from '@/lib/kyc';

/** Lockstep with investor-backend's `MeResponse` (routes/me.rs) and `TermsResponse` (routes/agreements.rs). */
export type InvestorTerms = { version: string; acceptedAt: string };
export type InvestorProfile = {
  did: string;
  terms: InvestorTerms | null;
  kycSubjectType: KycSubjectType | null;
  whitelistedVaults: string[];
};

export class InvestorProfileError extends Error {
  constructor(readonly status: number) {
    super(`Failed to load the investor profile (${status})`);
    this.name = 'InvestorProfileError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseInvestorTerms(value: unknown): InvestorTerms | null {
  if (!isRecord(value)) return null;
  const { version, acceptedAt } = value;
  if (typeof version !== 'string' || typeof acceptedAt !== 'string') return null;
  return { version, acceptedAt };
}

export function parseInvestorProfile(body: unknown): InvestorProfile | null {
  if (!isRecord(body) || typeof body.did !== 'string') return null;
  const vaults = Array.isArray(body.whitelistedVaults) ? body.whitelistedVaults.filter((v): v is string => typeof v === 'string') : [];
  return {
    did: body.did,
    terms: parseInvestorTerms(body.terms),
    kycSubjectType: parseKycSubjectType(body.kycSubjectType),
    whitelistedVaults: vaults,
  };
}

export async function fetchInvestorProfile(getAccessToken: () => Promise<string | null>, backendUrl: string | null | undefined): Promise<InvestorProfile> {
  const token = await getAccessToken();
  if (!token) throw new Error('Cannot load the investor profile: no Privy session');

  const res = await fetch(publicInvestorBackendEndpoint('/v1/auth/me', backendUrl), {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new InvestorProfileError(res.status);

  const profile = parseInvestorProfile(await res.json().catch(() => null));
  if (!profile) throw new Error('Investor profile response is malformed');
  return profile;
}
