/* /api/kyc/signatory: the caller's own applicant, read by its verified DID, and
   only the seven signatory fields leave the route. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const requirePrivyDid = vi.fn();
const fetchApplicantByExternalUserId = vi.fn();
const fetchApplicantById = vi.fn();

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

const VAULT = 'VaultPubkey1111111111111111111111111111111';
vi.mock('@/lib/chain/pdas', () => ({
  deriveVaultPda: () => ({ toBase58: () => VAULT }),
}));

vi.mock('@/lib/sumsub.server', () => ({
  SumsubUnconfiguredError,
  fetchApplicantByExternalUserId: (...args: unknown[]) => fetchApplicantByExternalUserId(...args),
  fetchApplicantById: (...args: unknown[]) => fetchApplicantById(...args),
}));

const { loader } = await import('~/routes/api.kyc.signatory');

const DID = 'did:privy:investor';

const APPROVED_INDIVIDUAL = {
  status: 200,
  body: {
    review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } },
    info: {
      firstName: 'Jane',
      lastName: 'Public',
      dob: '1990-01-01',
      idDocs: [{ firstName: 'Jane', lastName: 'Public', number: 'PASS-123456' }],
    },
  },
};

const APPROVED_COMPANY = {
  status: 200,
  body: {
    review: APPROVED_INDIVIDUAL.body.review,
    info: {
      companyInfo: {
        companyName: 'Acme Ltd',
        registrationNumber: 'REG-123456',
        beneficiaries: [
          { applicantId: 'signer-1', types: ['representative'] },
          { applicantId: 'owner-1', types: ['ubo'] },
        ],
      },
    },
  },
};

const SIGNER = {
  status: 200,
  body: {
    review: APPROVED_INDIVIDUAL.body.review,
    info: { firstName: 'John', lastName: 'Mock-Doe', dob: '1980-02-02' },
  },
};

function call(query: string) {
  const request = new Request(`https://app.example/api/kyc/signatory${query}`);
  return loader({ request } as Parameters<typeof loader>[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  requirePrivyDid.mockResolvedValue(DID);
  fetchApplicantByExternalUserId.mockResolvedValue(APPROVED_INDIVIDUAL);
  fetchApplicantById.mockResolvedValue({ status: 404, body: null });
});

describe('/api/kyc/signatory', () => {
  it('passes a session failure through', async () => {
    requirePrivyDid.mockRejectedValue(new PrivySessionError('missing_session', 401, 'no token'));
    const res = await call('?subject=individual');
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ error: 'missing_session' });
    expect(fetchApplicantByExternalUserId).not.toHaveBeenCalled();
  });

  it.each(['', '?subject=business'])('rejects the subject %j', async (query) => {
    const res = await call(query);
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_subject' });
    expect(fetchApplicantByExternalUserId).not.toHaveBeenCalled();
  });

  it("looks up the individual applicant of the caller's DID", async () => {
    await call('?subject=individual');
    expect(fetchApplicantByExternalUserId).toHaveBeenCalledWith(`${DID}-${VAULT}`);
  });

  it("looks up the company applicant of the caller's DID", async () => {
    await call('?subject=company');
    expect(fetchApplicantByExternalUserId).toHaveBeenCalledWith(`${DID}-company-${VAULT}`);
  });

  it("looks up the signer of the caller's company and names them", async () => {
    fetchApplicantByExternalUserId.mockResolvedValue(APPROVED_COMPANY);
    fetchApplicantById.mockResolvedValue(SIGNER);
    const res = await call('?subject=company');
    expect(res.status).toBe(200);
    expect(fetchApplicantById).toHaveBeenCalledTimes(1);
    expect(fetchApplicantById).toHaveBeenCalledWith('signer-1');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      subject: 'company',
      status: 'approved',
      name: 'Acme Ltd',
      acceptedNames: [],
      source: 'companyInfo',
      verified: false,
      signatoryName: 'John Mock-Doe',
    });
    expect(text).not.toContain('REG-123456');
    expect(text).not.toContain('1980-02-02');
  });

  it.each([
    ['fails', () => fetchApplicantById.mockRejectedValue(new Error('ECONNRESET'))],
    ['answers 500', () => fetchApplicantById.mockResolvedValue({ status: 500, body: null })],
  ])('keeps the company name when the signer lookup %s', async (_label, arrange) => {
    fetchApplicantByExternalUserId.mockResolvedValue(APPROVED_COMPANY);
    arrange();
    const res = await call('?subject=company');
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ name: 'Acme Ltd', signatoryName: null });
  });

  it('asks Sumsub for no signer of an individual', async () => {
    await call('?subject=individual');
    expect(fetchApplicantById).not.toHaveBeenCalled();
  });

  it('answers the seven signatory fields and nothing else of the applicant', async () => {
    const res = await call('?subject=individual');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      subject: 'individual',
      status: 'approved',
      name: 'Jane Public',
      acceptedNames: ['Jane Public'],
      source: 'info',
      verified: true,
      signatoryName: null,
    });
    expect(text).not.toContain('1990-01-01');
    expect(text).not.toContain('PASS-123456');
    expect(text).not.toContain('dob');
    expect(text).not.toContain('idDocs');
  });

  it('is none when Sumsub has no applicant yet', async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({ status: 404, body: null });
    const res = await call('?subject=individual');
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      status: 'none',
      name: null,
      acceptedNames: [],
      verified: false,
    });
  });

  it('answers 502 when Sumsub fails', async () => {
    fetchApplicantByExternalUserId.mockResolvedValue({ status: 500, body: null });
    const res = await call('?subject=individual');
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ error: 'sumsub_status_failed' });
  });

  it('answers 503 without Sumsub credentials', async () => {
    fetchApplicantByExternalUserId.mockRejectedValue(new SumsubUnconfiguredError('unset'));
    const res = await call('?subject=individual');
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ error: 'sumsub_unconfigured' });
  });

  it('answers 502 when Sumsub is unreachable', async () => {
    fetchApplicantByExternalUserId.mockRejectedValue(new Error('ECONNRESET'));
    const res = await call('?subject=individual');
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ error: 'sumsub_unreachable' });
  });
});
