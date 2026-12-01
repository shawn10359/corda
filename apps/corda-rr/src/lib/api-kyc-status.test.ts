/* /api/kyc/status answers `{ status, jurisdictionRejected }` from the applicant the shared Sumsub lookup returns. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const requirePrivyDid = vi.fn();
const fetchApplicantByExternalUserId = vi.fn();

class PrivySessionError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'PrivySessionError';
  }
}

class SumsubUnconfiguredError extends Error {}

vi.mock('@/lib/privy-session.server', () => ({
  PrivySessionError,
  requirePrivyDid: (...args: unknown[]) => requirePrivyDid(...args),
}));

vi.mock('@/lib/chain/pdas', () => ({
  deriveVaultPda: () => ({ toBase58: () => 'VaultPubkey1111111111111111111111111111111' }),
}));

vi.mock('@/lib/sumsub.server', () => ({
  SumsubUnconfiguredError,
  fetchApplicantByExternalUserId: (...args: unknown[]) => fetchApplicantByExternalUserId(...args),
}));

const { loader } = await import('~/routes/api.kyc.status');

function call() {
  const request = new Request('https://app.example/api/kyc/status?subject=individual');
  return loader({ request } as Parameters<typeof loader>[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  requirePrivyDid.mockResolvedValue('did:privy:investor');
});

describe('/api/kyc/status', () => {
  it("derives the status from the applicant's review", async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({
      status: 200,
      body: { review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } } },
    });
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({
      status: 'approved',
      jurisdictionRejected: false,
    });
  });

  it('is none when there is no applicant', async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({ status: 404, body: null });
    await expect((await call()).json()).resolves.toEqual({
      status: 'none',
      jurisdictionRejected: false,
    });
  });

  it('flags a final rejection for an unserved jurisdiction', async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({
      status: 200,
      body: {
        review: {
          reviewStatus: 'completed',
          reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL' },
        },
        questionnaires: [
          {
            id: 'investorJurisdiction',
            sections: {
              investorJurisdiction: {
                items: { applicableJurisdiction: { value: 'other' } },
              },
            },
          },
        ],
      },
    });
    await expect((await call()).json()).resolves.toEqual({
      status: 'rejected',
      jurisdictionRejected: true,
    });
  });

  it('answers 502 when Sumsub fails', async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({ status: 500, body: null });
    const res = await call();
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ error: 'sumsub_status_failed' });
  });
});
