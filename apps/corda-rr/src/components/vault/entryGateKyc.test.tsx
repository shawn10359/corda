import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgreementsContextValue } from '@/components/providers/AgreementsProvider';
import type { InvestorProfileContextValue } from '@/components/providers/InvestorProfileProvider';
import { AGREEMENT_VERSIONS } from '@/lib/agreements';
import type { InvestorProfile } from '@/lib/investor-records';
import type { KycReviewStatus } from '@/lib/kyc-status';
import { EntryGate } from '@/components/vault/EntryGate';

/* The gate's KYC step. Which screen it shows must follow the applicant's real
   review status from /api/kyc/status — never a WebSDK event, a widget error or
   pressing Back (PROT-3908/PROT-3909). */

const VAULT = 'VaultPubkey1111111111111111111111111111111';
const DID = 'did:privy:investor';
const ACCEPTED_TERMS = { version: AGREEMENT_VERSIONS.terms, acceptedAt: '2025-09-26T12:14:48Z' };
const PROFILE: InvestorProfile = {
  did: DID,
  terms: null,
  kycSubjectType: null,
  whitelistedVaults: [] as string[],
};

const wallet = {
  ready: true,
  connected: false,
  connecting: false,
  disconnecting: false,
  accessDenied: false,
  clearAccessDenied: vi.fn(),
  connect: vi.fn(async () => {}),
  signOut: vi.fn(async () => {}),
};

const agreements: AgreementsContextValue = {
  ready: true,
  authenticated: true,
  hasAccepted: () => true,
  accept: vi.fn(async () => {}),
  syncing: false,
};

let profile: InvestorProfile;
const refreshProfile = vi.fn(async () => profile);
const applyProfile = vi.fn((patch: Partial<InvestorProfile>) => {
  profile = { ...profile, ...patch };
});
let investorProfile: () => InvestorProfileContextValue;

vi.mock('@/components/providers/WalletProvider', () => ({
  useWallet: () => wallet,
}));
vi.mock('@/components/providers/AgreementsProvider', () => ({
  useAgreements: () => agreements,
}));
vi.mock('@/components/providers/InvestorProfileProvider', () => ({
  useInvestorProfile: () => investorProfile(),
}));
vi.mock('@privy-io/react-auth', () => ({
  useUser: () => ({
    user: { id: DID, email: { address: 'investor@example.com' } },
  }),
  usePrivy: () => ({ getAccessToken: vi.fn(async () => 'privy-token') }),
}));
vi.mock('react-router', () => ({
  useRouteLoaderData: () => ({
    publicConfig: { vaultAddress: VAULT, investorBackendUrl: '' },
  }),
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/vault', search: '', hash: '' }),
}));
vi.mock('@/lib/sign-out', () => ({ signOutAndLeave: vi.fn() }));

/** Stands in for the WebSDK, which cannot run in jsdom. Its props are captured
 *  so a test can fire the messages Sumsub sends, and mounts are counted because
 *  the real SDK reads its props once — a retry has to remount it. It renders
 *  the iframe the real one builds, scrolling="no" included. */
const sdk = { props: null as Record<string, any> | null, mounts: 0 };
vi.mock('@sumsub/websdk-react', async () => {
  const { createElement, useEffect } = await import('react');
  return {
    default: (props: Record<string, any>) => {
      sdk.props = props;
      useEffect(() => {
        sdk.mounts += 1;
      }, []);
      return createElement('iframe', { title: 'Sumsub', scrolling: 'no' });
    },
  };
});

let reviewStatus: KycReviewStatus;
let jurisdictionRejected: boolean;
let waitlistResponse: () => Response;
let statusUnavailable: boolean;
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.startsWith('/api/kyc/status')) {
    return statusUnavailable ? Response.json({ error: 'sumsub_unreachable' }, { status: 502 }) : Response.json({ status: reviewStatus, jurisdictionRejected });
  }
  if (url.startsWith('/api/kyc/token')) {
    return Response.json({ token: 'sumsub-token', email: null });
  }
  if (url.includes('/v1/kyc/subject-type')) {
    return Response.json({ ok: true, kycSubjectType: 'individual' });
  }
  if (url.includes('/v1/waitlist')) {
    return waitlistResponse();
  }
  throw new Error(`unexpected fetch: ${url}`);
});

const statusCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/kyc/status')).length;
const tokenCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/kyc/token')).length;

/** Renders and waits for the first status read to land. */
async function renderGate() {
  const result = render(<EntryGate />);
  await waitFor(() => expect(statusCalls()).toBeGreaterThan(0));
  return result;
}

/** Opens the widget the way an investor does. */
async function openWidget() {
  fireEvent.click(screen.getByRole('button', { name: /as an individual/ }));
  await waitFor(() => expect(sdk.props).not.toBeNull());
}

const submittedCard = () => screen.queryByText('KYC Verification Submitted');
const verifyStep = () => screen.queryByText('Eligible jurisdictions');

beforeEach(() => {
  wallet.ready = true;
  wallet.connected = false;
  agreements.ready = true;
  agreements.syncing = false;
  agreements.authenticated = true;
  profile = { ...PROFILE, terms: ACCEPTED_TERMS, kycSubjectType: 'individual' };
  investorProfile = () => ({
    ready: true,
    profile,
    error: null,
    refresh: refreshProfile,
    apply: applyProfile,
  });
  refreshProfile.mockClear();
  applyProfile.mockClear();
  reviewStatus = 'in_progress';
  jurisdictionRejected = false;
  statusUnavailable = false;
  sdk.props = null;
  sdk.mounts = 0;
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  fetchMock.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EntryGate KYC status source', () => {
  it("reads the applicant's status instead of asking Privy on a timer", async () => {
    reviewStatus = 'pending';
    await renderGate();

    await waitFor(() => expect(submittedCard()).not.toBeNull());
    expect(screen.getByText(/Your verification is being reviewed/)).toBeTruthy();
  });

  it('holds the investor on a wait once Sumsub has passed them, until the whitelist write lands', async () => {
    reviewStatus = 'approved';
    await renderGate();

    await waitFor(() => expect(screen.queryByText('Verification Approved')).not.toBeNull());
    expect(screen.getByText(/finishing setting up your access/)).toBeTruthy();
  });

  it('opens the gate once the vault is whitelisted, whatever Sumsub says', async () => {
    profile = { ...profile, whitelistedVaults: [VAULT] };
    reviewStatus = 'pending';
    render(<EntryGate />);

    await waitFor(() => expect(screen.queryByText('Connect your wallet')).not.toBeNull());
    expect(submittedCard()).toBeNull();
    // The whitelist is the answer, so nothing is read or polled.
    expect(statusCalls()).toBe(0);
  });

  it('ends the flow on a final rejection', async () => {
    reviewStatus = 'rejected';
    await renderGate();

    await waitFor(() => expect(screen.queryByText('KYC Rejected')).not.toBeNull());
    expect(screen.getByText('We were unable to verify your identity.')).toBeTruthy();
    expect(screen.queryByText(/available in your jurisdiction/)).toBeNull();
  });

  it('says the jurisdiction is not served yet, not that the identity failed', async () => {
    reviewStatus = 'rejected';
    jurisdictionRejected = true;
    await renderGate();

    await waitFor(() => expect(screen.queryByText('KYC Rejected')).not.toBeNull());
    expect(screen.getByText("Corda isn't available in your jurisdiction yet. If you opted in, we'll email you when it is.")).toBeTruthy();
    expect(screen.queryByText('We were unable to verify your identity.')).toBeNull();
    expect(screen.getByText('contact support')).toBeTruthy();
  });

  it('keeps a retryable rejection in the flow rather than rejecting the investor', async () => {
    reviewStatus = 'resubmission_required';
    await renderGate();

    await waitFor(() => expect(verifyStep()).not.toBeNull());
    expect(screen.queryByText('KYC Rejected')).toBeNull();
    expect(submittedCard()).toBeNull();
  });

  it('asks for nothing when no verification type has been chosen', async () => {
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);

    await waitFor(() => expect(verifyStep()).not.toBeNull());
    expect(statusCalls()).toBe(0);
  });

  it('polls the profile every 10 s while approved and not yet whitelisted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    reviewStatus = 'approved';
    const { rerender } = await renderGate();
    await waitFor(() => expect(screen.queryByText('Verification Approved')).not.toBeNull());
    expect(refreshProfile).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refreshProfile).toHaveBeenCalledTimes(2);

    profile = { ...profile, whitelistedVaults: [VAULT] };
    rerender(<EntryGate />);
    await waitFor(() => expect(screen.queryByText('Connect your wallet')).not.toBeNull());

    await vi.advanceTimersByTimeAsync(20_000);
    expect(refreshProfile).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('records the chosen type on the profile before minting the token', async () => {
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);
    await waitFor(() => expect(verifyStep()).not.toBeNull());

    await openWidget();

    expect(applyProfile).toHaveBeenCalledWith({ kycSubjectType: 'individual' });
    const applied = applyProfile.mock.invocationCallOrder[0];
    const minted = fetchMock.mock.invocationCallOrder[fetchMock.mock.calls.findIndex(([u]) => String(u).startsWith('/api/kyc/token'))];
    expect(applied).toBeLessThan(minted);
  });

  it('shows a retrying card when the profile cannot load', async () => {
    investorProfile = () => ({
      ready: false,
      profile: null,
      error: 503,
      refresh: refreshProfile,
      apply: applyProfile,
    });
    agreements.ready = false;
    render(<EntryGate />);

    expect(screen.getByText('Account unavailable')).toBeTruthy();
    expect(verifyStep()).toBeNull();
  });
});

describe('EntryGate KYC review notice', () => {
  // Temporary: delete once reviews start, with the start sentence.
  it('shows the review start date just above Verify as an individual', async () => {
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);

    const notice = await screen.findByRole('note');
    const [start] = notice.querySelectorAll('p');
    expect(start.textContent).toBe('We start reviewing KYC and KYB applications on Thursday 19 November. You can apply now.');
    expect(notice.nextElementSibling?.textContent).toContain('Verify as an individual');
  });

  it('shows the review hours under the start date (PROT-4119)', async () => {
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);

    const notice = await screen.findByRole('note');
    const paragraphs = notice.querySelectorAll('p');
    expect(paragraphs[paragraphs.length - 1].textContent).toBe(
      'We review applications Monday to Friday, 06:30–15:00 UTC (01:30–10:00 ET). Applications sent outside these hours are reviewed on the next working day.'
    );
  });
});

describe('EntryGate widget scrolling (PROT-4004)', () => {
  it("lets the widget's iframe scroll what does not fit", async () => {
    await renderGate();
    await openWidget();

    await waitFor(() => expect(screen.getByTitle('Sumsub').hasAttribute('scrolling')).toBe(false));
  });

  it('holds the page behind still while the gate is up', async () => {
    const { unmount } = await renderGate();
    await openWidget();
    expect(document.documentElement.style.overflow).toBe('hidden');

    unmount();

    expect(document.documentElement.style.overflow).toBe('');
  });
});

describe('EntryGate mid-flow Back (PROT-3908)', () => {
  it("does not treat the routing level's submission as the investor's", async () => {
    await renderGate();
    await openWidget();

    // What a jurisdiction workflow fires partway through onboarding.
    sdk.props?.onMessage('idCheck.onStepCompleted', {});
    sdk.props?.onMessage('idCheck.onApplicantSubmitted', {
      reviewStatus: 'pending',
    });
    sdk.props?.onMessage('idCheck.onApplicantStatusChanged', {
      reviewStatus: 'pending',
    });

    // Sumsub still has nothing under review, so neither do we.
    await waitFor(() => expect(statusCalls()).toBeGreaterThan(1));
    expect(submittedCard()).toBeNull();
  });

  it('returns to the verification step, still in progress', async () => {
    await renderGate();
    await openWidget();
    sdk.props?.onMessage('idCheck.onApplicantSubmitted', {
      reviewStatus: 'pending',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    await waitFor(() => expect(verifyStep()).not.toBeNull());
    expect(submittedCard()).toBeNull();
    expect(screen.getByRole('button', { name: /Continue as an individual/ })).toBeTruthy();
  });

  it('stays in progress when the status cannot be read at all', async () => {
    await renderGate();
    await openWidget();
    sdk.props?.onMessage('idCheck.onApplicantSubmitted', {
      reviewStatus: 'pending',
    });

    // Nothing left to tell the gate what happened.
    statusUnavailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    await waitFor(() => expect(verifyStep()).not.toBeNull());
    expect(submittedCard()).toBeNull();
  });

  it('resumes the same applicant when the flow is reopened', async () => {
    await renderGate();
    await openWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(verifyStep()).not.toBeNull());

    await openWidget();

    // Same level, so the route mints against the same externalUserId.
    expect(tokenCalls()).toBe(2);
    for (const [url] of fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/kyc/token'))) {
      expect(String(url)).toBe('/api/kyc/token?subject=individual');
    }
  });
});

describe('EntryGate pending business (PROT-4229)', () => {
  it('reopens the widget on the same applicant so the associated parties can be reached', async () => {
    profile = { ...profile, kycSubjectType: 'company' };
    reviewStatus = 'pending';
    await renderGate();

    fireEvent.click(await screen.findByRole('button', { name: /View associated parties/ }));

    await waitFor(() => expect(sdk.props).not.toBeNull());
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/kyc/token?subject=company')).toBe(true);
  });

  it('offers nothing to reopen to a pending individual', async () => {
    reviewStatus = 'pending';
    await renderGate();

    await waitFor(() => expect(submittedCard()).not.toBeNull());
    expect(screen.queryByRole('button', { name: /View associated parties/ })).toBeNull();
  });
});

describe('EntryGate finished widget (PROT-4097)', () => {
  const continueButton = () => screen.queryByRole('button', { name: /Continue/ });

  it.each([
    ['submitted', 'pending', 'KYC Verification Submitted'],
    ['approved', 'approved', 'Verification Approved'],
  ] as const)('offers a way out once Sumsub has %s the investor', async (_, status, card) => {
    await renderGate();
    await openWidget();
    expect(continueButton()).toBeNull();

    reviewStatus = status;
    sdk.props?.onMessage('idCheck.onApplicantStatusChanged', {
      reviewStatus: 'completed',
    });
    await waitFor(() => expect(continueButton()).not.toBeNull());

    fireEvent.click(continueButton()!);

    await waitFor(() => expect(screen.queryByText(card)).not.toBeNull());
    expect(screen.queryByText('Identity Verification')).toBeNull();
  });

  it('offers none mid-flow, when the routing level is all that was submitted', async () => {
    await renderGate();
    await openWidget();

    sdk.props?.onMessage('idCheck.onApplicantSubmitted', {
      reviewStatus: 'pending',
    });

    await waitFor(() => expect(statusCalls()).toBeGreaterThan(1));
    expect(continueButton()).toBeNull();
  });
});

describe('EntryGate widget left open past its token (PROT-4136)', () => {
  const TTL_MS = 3600 * 1000;
  const widget = () => screen.queryByText('Identity Verification');

  /** Opens the widget and has Sumsub report the review as running. */
  async function openFinishedWidget() {
    await renderGate();
    await openWidget();
    reviewStatus = 'pending';
    sdk.props?.onMessage('idCheck.onApplicantStatusChanged', {
      reviewStatus: 'completed',
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Continue/ })).not.toBeNull());
  }

  function returnToTab(atMs: number) {
    vi.spyOn(Date, 'now').mockReturnValue(atMs);
    fireEvent(document, new Event('visibilitychange'));
  }

  it('shows the submitted card, not the widget, to an investor who comes back after the token ran out', async () => {
    const openedAt = Date.now();
    await openFinishedWidget();

    returnToTab(openedAt + TTL_MS);

    await waitFor(() => expect(submittedCard()).not.toBeNull());
    expect(widget()).toBeNull();
  });

  it('closes the widget before the token runs out while the tab stays open', async () => {
    // shouldAdvanceTime keeps waitFor's own timers running.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const openedAt = Date.now();
    await openFinishedWidget();

    // Past the close point (a minute before expiry), still inside the token.
    vi.spyOn(Date, 'now').mockReturnValue(openedAt + TTL_MS - 30_000);
    await vi.advanceTimersByTimeAsync(TTL_MS);

    await waitFor(() => expect(submittedCard()).not.toBeNull());
    expect(widget()).toBeNull();
  });

  it('keeps the widget when the investor comes back well within the token', async () => {
    const openedAt = Date.now();
    await openFinishedWidget();

    returnToTab(openedAt + 10 * 60 * 1000);

    expect(widget()).not.toBeNull();
  });

  it('keeps the widget mid-flow, when the investor may still be filling it in', async () => {
    const openedAt = Date.now();
    await renderGate();
    await openWidget();

    returnToTab(openedAt + TTL_MS);

    expect(widget()).not.toBeNull();
    expect(verifyStep()).toBeNull();
  });
});

describe('EntryGate widget failure (PROT-3909)', () => {
  it('offers a retry instead of a submitted state', async () => {
    await renderGate();
    await openWidget();

    sdk.props?.onError({ code: 'unknown' });

    await waitFor(() => expect(screen.queryByText('Identity verification could not be loaded.')).not.toBeNull());
    expect(submittedCard()).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('re-requests the token and remounts the widget on a retry', async () => {
    await renderGate();
    await openWidget();
    const mountsBefore = sdk.mounts;
    sdk.props?.onError({ code: 'unknown' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(tokenCalls()).toBe(2));
    await waitFor(() => expect(sdk.mounts).toBe(mountsBefore + 1));
  });

  it('still shows the submitted card when the failure follows a real submission', async () => {
    await renderGate();
    await openWidget();

    reviewStatus = 'pending';
    sdk.props?.onError({ code: 'unknown' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    await waitFor(() => expect(submittedCard()).not.toBeNull());
  });
});

describe('EntryGate open widget (PROT-4006)', () => {
  // A remount starts Sumsub over and drops whatever the current step held.
  it.each([
    ['the wallet provider', () => (wallet.ready = false), () => (wallet.ready = true)],
    ['the agreements provider', () => (agreements.ready = false), () => (agreements.ready = true)],
    ['an agreements sync', () => (agreements.syncing = true), () => (agreements.syncing = false)],
  ])('stays mounted while %s briefly drops out', async (_, drop, restore) => {
    const { rerender } = await renderGate();
    await openWidget();
    await waitFor(() => expect(sdk.mounts).toBe(1));

    drop();
    rerender(<EntryGate />);
    restore();
    rerender(<EntryGate />);

    expect(sdk.mounts).toBe(1);
    expect(tokenCalls()).toBe(1);
  });

  it('still sends a signed-out investor to sign in', async () => {
    const { rerender } = await renderGate();
    await openWidget();

    agreements.authenticated = false;
    rerender(<EntryGate />);

    expect(screen.queryByText('Identity Verification')).toBeNull();
  });
});

describe('EntryGate children', () => {
  const page = () => screen.queryByText('vault details');
  const renderWithPage = () =>
    render(
      <EntryGate>
        <p>vault details</p>
      </EntryGate>
    );

  it('renders the page only once the investor is approved and connected', () => {
    profile = { ...profile, whitelistedVaults: [VAULT] };
    wallet.connected = true;
    renderWithPage();
    expect(page()).not.toBeNull();
  });

  it('keeps the page out of the DOM while KYC is outstanding', async () => {
    reviewStatus = 'pending';
    renderWithPage();
    await waitFor(() => expect(submittedCard()).not.toBeNull());
    expect(page()).toBeNull();
  });

  it('keeps the page out of the DOM before the wallet is connected', () => {
    profile = { ...profile, whitelistedVaults: [VAULT] };
    renderWithPage();
    expect(screen.getByText('Connect your wallet')).toBeTruthy();
    expect(page()).toBeNull();
  });

  it('keeps the page out of the DOM until the session is known', () => {
    wallet.ready = false;
    renderWithPage();
    expect(page()).toBeNull();
  });
});

describe('EntryGate Corda pioneers waitlist', () => {
  const joinButton = () => screen.getByRole('button', { name: /Join the Corda pioneers/ });
  const waitlistCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/waitlist'));

  it('joins with the Privy token and says so on the button', async () => {
    waitlistResponse = () => new Response(null, { status: 202 });
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);

    fireEvent.click(await screen.findByRole('button', { name: /Join the Corda pioneers/ }));

    expect(await screen.findByRole('button', { name: 'You have been added to the Corda pioneers' })).toBeTruthy();
    const [, init] = waitlistCalls()[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer privy-token');
    expect(screen.queryByRole('alert')).toBeNull();

    // Already on the list: a further click sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'You have been added to the Corda pioneers' }));
    expect(waitlistCalls()).toHaveLength(1);
  });

  it('shows an error under the button when the backend refuses, and a retry clears it', async () => {
    waitlistResponse = () => Response.json({ error: 'records_unavailable' }, { status: 503 });
    profile = { ...profile, kycSubjectType: null };
    render(<EntryGate />);

    fireEvent.click(await screen.findByRole('button', { name: /Join the Corda pioneers/ }));

    expect((await screen.findByRole('alert')).textContent).toBe('Error adding user to Corda pioneers');
    expect(joinButton()).toBeTruthy();

    waitlistResponse = () => new Response(null, { status: 202 });
    fireEvent.click(joinButton());
    expect(await screen.findByRole('button', { name: 'You have been added to the Corda pioneers' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
