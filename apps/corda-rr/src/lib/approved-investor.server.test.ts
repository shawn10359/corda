// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const requireAppSession = vi.fn<() => Promise<{ did: string; exp: number } | null>>();
const fetchApplicant = vi.fn<(externalUserId: string) => Promise<{ status: number; body: unknown }>>();

vi.mock('./app-session.server', () => ({
  requireAppSession: () => requireAppSession(),
  isProductionRuntime: () => process.env.NODE_ENV === 'production',
}));
vi.mock('./chain/pdas', () => ({ deriveVaultPda: () => ({ toBase58: () => 'VAULT' }) }));
vi.mock('./sumsub.server', async () => {
  class SumsubUnconfiguredError extends Error {}
  return { SumsubUnconfiguredError, fetchApplicantByExternalUserId: (id: string) => fetchApplicant(id) };
});

const { requireApprovedInvestor } = await import('./approved-investor.server');
const { SumsubUnconfiguredError } = await import('./sumsub.server');

const request = new Request('http://localhost/offering-memorandum');
const GREEN = { status: 200, body: { review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } } } };
const PENDING = { status: 200, body: { review: { reviewStatus: 'pending' } } };
const REJECTED = { status: 200, body: { review: { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'RED' } } } };
const NONE = { status: 404, body: null };

async function thrownBy(run: Promise<unknown>): Promise<Response> {
  try {
    await run;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
  throw new Error('expected a thrown Response');
}

function answer(individual: { status: number; body: unknown }, company: { status: number; body: unknown }) {
  fetchApplicant.mockImplementation(async (id) => (id.includes('-company-') ? company : individual));
}

beforeEach(() => {
  requireAppSession.mockResolvedValue({ did: 'did:privy:alice', exp: Math.floor(Date.now() / 1000) + 600 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('requireApprovedInvestor', () => {
  it('lets an approved individual through', async () => {
    answer(GREEN, NONE);
    await expect(requireApprovedInvestor(request)).resolves.toBeUndefined();
  });

  it('lets an approved business through', async () => {
    answer(NONE, GREEN);
    await expect(requireApprovedInvestor(request)).resolves.toBeUndefined();
  });

  it('sends an investor still in review to the vault, uncached', async () => {
    answer(PENDING, NONE);
    const response = await thrownBy(requireApprovedInvestor(request));
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/vault');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('sends a rejected investor to the vault', async () => {
    answer(REJECTED, NONE);
    const response = await thrownBy(requireApprovedInvestor(request));
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/vault');
  });

  it('passes on the sign-in redirect without asking Sumsub', async () => {
    requireAppSession.mockRejectedValue(new Response(null, { status: 302, headers: { Location: '/login' } }));
    const response = await thrownBy(requireApprovedInvestor(request));
    expect(response.headers.get('Location')).toBe('/login');
    expect(fetchApplicant).not.toHaveBeenCalled();
  });

  it('fails closed when Sumsub errors', async () => {
    answer({ status: 500, body: null }, NONE);
    const response = await thrownBy(requireApprovedInvestor(request));
    expect(response.status).toBe(503);
  });

  it('fails closed without Sumsub in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    fetchApplicant.mockRejectedValue(new SumsubUnconfiguredError('unset'));
    const response = await thrownBy(requireApprovedInvestor(request));
    expect(response.status).toBe(503);
  });

  it('stands aside without Sumsub outside production', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    fetchApplicant.mockRejectedValue(new SumsubUnconfiguredError('unset'));
    await expect(requireApprovedInvestor(request)).resolves.toBeUndefined();
  });
});
