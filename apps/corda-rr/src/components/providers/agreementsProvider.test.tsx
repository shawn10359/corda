import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivyAgreementsBridge, useAgreements, type AgreementsContextValue } from '@/components/providers/AgreementsProvider';
import { InvestorProfileProvider } from '@/components/providers/InvestorProfileProvider';
import { AGREEMENT_VERSIONS } from '@/lib/agreements';
import type { InvestorProfile } from '@/lib/investor-records';

/* Terms can be accepted before sign-in (kept in this browser) and are
   copied to the investor record once they sign in. Privy and the
   investor-backend are replaced with plain state and a fetch stub. */

const DID = 'did:privy:investor';
const ACCEPTED = { termsAcceptedAt: 1_758_888_888, termsVersion: AGREEMENT_VERSIONS.terms };
const ACCEPTED_TERMS = { version: AGREEMENT_VERSIONS.terms, acceptedAt: '2025-09-26T12:14:48Z' };
const PROFILE: InvestorProfile = {
  did: DID,
  terms: null,
  kycSubjectType: null,
  whitelistedVaults: [] as string[],
};

let privy: { ready: boolean; authenticated: boolean };
let privyUser: { id: string } | null;

vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => ({ ...privy, getAccessToken: async () => 'token' }),
  useUser: () => ({ user: privyUser }),
}));

let profile: InvestorProfile;
let profileResponse: () => Promise<Response>;
let acceptResponse: () => Promise<Response>;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/v1/auth/me')) return profileResponse();
  if (url.endsWith('/v1/auth/accept-agreement') && init?.method === 'POST') {
    return acceptResponse();
  }
  throw new Error(`unexpected fetch: ${url}`);
});
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').length;
const gets = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v1/auth/me')).length;

let ctx: AgreementsContextValue;
function Probe() {
  ctx = useAgreements();
  return null;
}
const renderBridge = () =>
  render(
    <InvestorProfileProvider>
      <PrivyAgreementsBridge>
        <Probe />
      </PrivyAgreementsBridge>
    </InvestorProfileProvider>
  );

const stored = () => JSON.parse(window.localStorage.getItem('corda_agreements') ?? '{}');
const storeLocally = (value: object) => window.localStorage.setItem('corda_agreements', JSON.stringify(value));

beforeEach(() => {
  privy = { ready: true, authenticated: false };
  privyUser = null;
  profile = PROFILE;
  profileResponse = async () => Response.json(profile);
  acceptResponse = async () => Response.json({ ok: true, terms: ACCEPTED_TERMS });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  window.localStorage.clear();
  fetchMock.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PrivyAgreementsBridge', () => {
  it('keeps a signed-out acceptance in this browser only', async () => {
    renderBridge();
    expect(ctx.hasAccepted('terms')).toBe(false);

    await act(() => ctx.accept('terms'));

    expect(ctx.hasAccepted('terms')).toBe(true);
    expect(stored()).toMatchObject({ termsVersion: AGREEMENT_VERSIONS.terms });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('after sign-in', () => {
    beforeEach(() => {
      privy = { ready: true, authenticated: true };
      privyUser = { id: DID };
    });

    it('is not ready until the signed-in profile has loaded', async () => {
      let resolve!: (r: Response) => void;
      profileResponse = () => new Promise((r) => (resolve = r));
      renderBridge();

      await waitFor(() => expect(gets()).toBe(1));
      expect(ctx.ready).toBe(false);

      await act(async () => resolve(Response.json(profile)));

      await waitFor(() => expect(ctx.ready).toBe(true));
    });

    it('copies the browser acceptance to the investor record', async () => {
      storeLocally(ACCEPTED);
      let release!: (r: Response) => void;
      acceptResponse = () => new Promise((r) => (release = r));
      renderBridge();

      await waitFor(() => expect(ctx.syncing).toBe(true));
      await act(async () => release(Response.json({ ok: true, terms: ACCEPTED_TERMS })));

      await waitFor(() => expect(ctx.hasAccepted('terms')).toBe(true));
      expect(ctx.syncing).toBe(false);
      expect(posts()).toBe(1);
      expect(stored().did).toBe(DID);
    });

    it('asks again when the user accepted an earlier version of the terms', async () => {
      profile = {
        ...PROFILE,
        terms: { version: '1.0', acceptedAt: '2024-01-01T00:00:00Z' },
      };
      renderBridge();

      await waitFor(() => expect(ctx.ready).toBe(true));
      expect(ctx.hasAccepted('terms')).toBe(false);
    });

    it('ignores a browser acceptance recorded for someone else', async () => {
      storeLocally({ ...ACCEPTED, did: 'did:privy:someone-else' });
      renderBridge();

      await waitFor(() => expect(ctx.ready).toBe(true));
      expect(ctx.syncing).toBe(false);
      expect(ctx.hasAccepted('terms')).toBe(false);
      expect(posts()).toBe(0);
    });

    it('asks again when the copy to the record fails', async () => {
      storeLocally(ACCEPTED);
      acceptResponse = async () => new Response('', { status: 503 });
      renderBridge();

      await waitFor(() => expect(posts()).toBe(1));
      await waitFor(() => expect(ctx.syncing).toBe(false));
      expect(ctx.hasAccepted('terms')).toBe(false);
      expect(stored()).toEqual({});
    });

    it('applies the accept response without re-reading the profile', async () => {
      renderBridge();
      await waitFor(() => expect(ctx.ready).toBe(true));
      expect(ctx.hasAccepted('terms')).toBe(false);

      await act(() => ctx.accept('terms'));

      expect(ctx.hasAccepted('terms')).toBe(true);
      expect(posts()).toBe(1);
      expect(gets()).toBe(1);
      expect(stored().did).toBe(DID);
    });
  });
});
