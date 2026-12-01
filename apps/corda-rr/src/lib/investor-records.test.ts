import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchInvestorProfile, InvestorProfileError, parseInvestorProfile } from '@/lib/investor-records';

const DID = 'did:privy:investor';
const VAULT = 'VaultPubkey1111111111111111111111111111111';
const TERMS = { version: '2.0', acceptedAt: '2025-09-26T12:14:48Z' };

describe('parseInvestorProfile', () => {
  it('accepts the documented shape', () => {
    expect(
      parseInvestorProfile({
        did: DID,
        terms: TERMS,
        kycSubjectType: 'company',
        whitelistedVaults: [VAULT],
      })
    ).toEqual({
      did: DID,
      terms: TERMS,
      kycSubjectType: 'company',
      whitelistedVaults: [VAULT],
    });
  });

  it('nulls the terms when absent or malformed', () => {
    expect(parseInvestorProfile({ did: DID })?.terms).toBeNull();
    expect(parseInvestorProfile({ did: DID, terms: null })?.terms).toBeNull();
    expect(parseInvestorProfile({ did: DID, terms: { version: '2.0' } })?.terms).toBeNull();
    expect(parseInvestorProfile({ did: DID, terms: { version: 2, acceptedAt: 'x' } })?.terms).toBeNull();
  });

  it('nulls an unknown KYC subject type', () => {
    expect(parseInvestorProfile({ did: DID, kycSubjectType: 'business' })?.kycSubjectType).toBeNull();
  });

  it('drops non-string vault entries', () => {
    expect(parseInvestorProfile({ did: DID, whitelistedVaults: [VAULT, 1, null, {}] })?.whitelistedVaults).toEqual([VAULT]);
    expect(parseInvestorProfile({ did: DID, whitelistedVaults: 'nope' })?.whitelistedVaults).toEqual([]);
  });

  it('is null without a string did', () => {
    expect(parseInvestorProfile({ terms: TERMS })).toBeNull();
    expect(parseInvestorProfile({ did: 1 })).toBeNull();
    expect(parseInvestorProfile(null)).toBeNull();
    expect(parseInvestorProfile([])).toBeNull();
  });
});

describe('fetchInvestorProfile', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('sends the Privy token to /v1/auth/me', async () => {
    fetchMock.mockResolvedValue(Response.json({ did: DID, terms: null, kycSubjectType: null, whitelistedVaults: [] }));

    const profile = await fetchInvestorProfile(async () => 'privy-token', 'https://backend.example/');

    expect(profile.did).toBe(DID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://backend.example/v1/auth/me');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer privy-token' });
  });

  it('throws an InvestorProfileError carrying the status', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));

    const error = await fetchInvestorProfile(async () => 't', '').catch((e) => e);

    expect(error).toBeInstanceOf(InvestorProfileError);
    expect((error as InvestorProfileError).status).toBe(503);
  });

  it('throws without a Privy session', async () => {
    await expect(fetchInvestorProfile(async () => null, '')).rejects.toThrow(/no Privy session/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
