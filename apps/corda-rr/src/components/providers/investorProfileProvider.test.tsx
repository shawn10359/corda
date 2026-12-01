import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvestorProfileProvider, RETRY_MS, useInvestorProfile, type InvestorProfileContextValue } from '@/components/providers/InvestorProfileProvider';
import { AGREEMENT_VERSIONS } from '@/lib/agreements';
import type { InvestorProfile } from '@/lib/investor-records';

/* One profile load per signed-in DID, shared by every consumer, retried until
   it lands. Privy and the investor-backend are replaced with plain state and a
   fetch stub. */

const DID = 'did:privy:investor';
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

type Pending = { resolve: (r: Response) => void };
const pending: Pending[] = [];
let profileResponse: () => Promise<Response>;
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.endsWith('/v1/auth/me')) return profileResponse();
  throw new Error(`unexpected fetch: ${url}`);
});
/** Every GET waits until the test answers it. */
const holdRequests = () => {
  profileResponse = () => new Promise((resolve) => pending.push({ resolve }));
};

let ctx: InvestorProfileContextValue;
function Probe() {
  ctx = useInvestorProfile();
  return null;
}
const renderProvider = () =>
  render(
    <InvestorProfileProvider backendUrl='https://backend.example'>
      <Probe />
    </InvestorProfileProvider>
  );

beforeEach(() => {
  privy = { ready: true, authenticated: true };
  privyUser = { id: DID };
  pending.length = 0;
  profileResponse = async () => Response.json(PROFILE);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  fetchMock.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('InvestorProfileProvider', () => {
  it('loads the profile once the user is signed in', async () => {
    privy = { ready: true, authenticated: false };
    privyUser = null;
    const { rerender } = renderProvider();
    expect(ctx).toMatchObject({ ready: true, profile: null, error: null });
    expect(fetchMock).not.toHaveBeenCalled();

    privy = { ready: true, authenticated: true };
    privyUser = { id: DID };
    rerender(
      <InvestorProfileProvider backendUrl='https://backend.example'>
        <Probe />
      </InvestorProfileProvider>
    );

    await waitFor(() => expect(ctx.profile).toEqual(PROFILE));
    expect(ctx.ready).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://backend.example/v1/auth/me');
  });

  it('shares one in-flight request', async () => {
    holdRequests();
    renderProvider();
    await waitFor(() => expect(pending).toHaveLength(1));

    let first!: Promise<InvestorProfile | null>;
    let second!: Promise<InvestorProfile | null>;
    act(() => {
      first = ctx.refresh();
      second = ctx.refresh();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => pending[0].resolve(Response.json(PROFILE)));

    expect(await first).toEqual(PROFILE);
    expect(await second).toEqual(PROFILE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('applies a patch to the held profile', async () => {
    renderProvider();
    await waitFor(() => expect(ctx.ready).toBe(true));

    act(() => ctx.apply({ terms: ACCEPTED_TERMS, kycSubjectType: 'company' }));

    expect(ctx.profile).toEqual({
      ...PROFILE,
      terms: ACCEPTED_TERMS,
      kycSubjectType: 'company',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('drops the profile on sign-out', async () => {
    const { rerender } = renderProvider();
    await waitFor(() => expect(ctx.profile).toEqual(PROFILE));

    privy = { ready: true, authenticated: false };
    privyUser = null;
    rerender(
      <InvestorProfileProvider backendUrl='https://backend.example'>
        <Probe />
      </InvestorProfileProvider>
    );

    expect(ctx.profile).toBeNull();
    expect(ctx.ready).toBe(true);
    expect(ctx.error).toBeNull();
  });

  it('retries a failed first load', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Testing Library drives faked timers only through a `jest` global.
    vi.stubGlobal('jest', {
      advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms),
    });
    profileResponse = async () => new Response('', { status: 503 });
    renderProvider();

    await waitFor(() => expect(ctx.error).toBe(503));
    expect(ctx.ready).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    profileResponse = async () => Response.json(PROFILE);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    });

    await waitFor(() => expect(ctx.profile).toEqual(PROFILE));
    expect(ctx.error).toBeNull();
    expect(ctx.ready).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ignores a profile for another DID', async () => {
    profileResponse = async () => Response.json({ ...PROFILE, did: 'did:privy:someone-else' });
    renderProvider();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(ctx.profile).toBeNull();
    expect(ctx.ready).toBe(false);
    expect(ctx.error).toBeNull();
  });

  it('drops an in-flight load for the previous DID', async () => {
    holdRequests();
    const { rerender } = renderProvider();
    await waitFor(() => expect(pending).toHaveLength(1));

    const OTHER = 'did:privy:other';
    privyUser = { id: OTHER };
    rerender(
      <InvestorProfileProvider backendUrl='https://backend.example'>
        <Probe />
      </InvestorProfileProvider>
    );
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => pending[0].resolve(Response.json(PROFILE)));
    expect(ctx.profile).toBeNull();
    expect(ctx.ready).toBe(false);

    await act(async () => pending[1].resolve(Response.json({ ...PROFILE, did: OTHER })));

    await waitFor(() => expect(ctx.ready).toBe(true));
    expect(ctx.profile?.did).toBe(OTHER);
  });
});
