import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useRouteLoaderData } from 'react-router';
import { AlertTriangle, CheckCircle, ChevronLeft, Clock, XCircle } from 'lucide-react';
import { ONBOARDING_SUPPORT_CONTACT_EMAIL } from '@/lib/legal-config';
import { Spinner, SplitButton } from '@/components/ui';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';
import InfoIcon from '@/components/ui/InfoIcon';
import { EntryFlowCard } from '@/components/vault/EntryFlowCard';
import { KycReviewStartNotice } from '@/components/vault/KycReviewStartNotice';
import { TermsConsentCard } from '@/components/legal/TermsConsentCard';
import { TermsDeclinedCard } from '@/components/legal/TermsDeclinedCard';
import { useWallet } from '@/components/providers/WalletProvider';
import { useAgreements } from '@/components/providers/AgreementsProvider';
import { usePrivy, useUser } from '@privy-io/react-auth';
import { signOutAndLeave } from '@/lib/sign-out';
import SumsubWebSdk from '@sumsub/websdk-react';
import { KYC_MOCK, type KycSubjectType, SUMSUB_TOKEN_TTL_SECONDS, recordKycSubjectType } from '@/lib/kyc';
import { track } from '@/lib/analytics';
import { joinWaitlist } from '@/lib/waitlist-api';
import { fetchKycReviewStatus, type KycReviewStatus } from '@/lib/kyc-status';
import { useInvestorProfile } from '@/components/providers/InvestorProfileProvider';
import { useNoWallet } from '@/components/providers/NoWalletProvider';
import { addRedirectParamToGatePath } from '@/lib/redirect-to';

/**
 * Renders the gate modal over the page chrome. `children` (the page itself)
 * render only once the investor is through: nothing eligible-only is in the
 * DOM before that, so hiding the modal reveals nothing.
 *
 *   no Privy session           → sends the investor to /login, which owns
 *                                sign-in (and its "Access restricted" result)
 *   terms declined             → "Access restricted" (declined the terms)
 *                                card; "Back to Corda.xyz" signs out
 *
 */

/** How often the gate re-reads a review that is still running, and how often
 *  it re-reads the investor profile for the vault access that follows an approval. */
const REVIEW_POLL_MS = 10_000;
const WHITELIST_POLL_MS = 10_000;

/** A finished widget is closed this long before its token expires. Left open,
 *  Sumsub shows "Verification expired" until the token is renewed, which reads
 *  as a failed KYC to an investor whose review is still running (PROT-4136). */
const SUMSUB_CLOSE_BEFORE_EXPIRY_MS = 60_000;

const ELIGIBLE_JURISDICTIONS = [
  { jurisdiction: 'United Kingdom', investors: 'Professional clients' },
  { jurisdiction: 'Switzerland', investors: 'Professional or CHF 100k+' },
  { jurisdiction: 'Luxembourg', investors: 'Qualified or €100k+' },
  { jurisdiction: 'Belgium', investors: '€100k+' },
  { jurisdiction: 'Abu Dhabi (ADGM)', investors: 'Professional clients' },
  { jurisdiction: 'Dubai (DIFC)', investors: 'Companies or US$100k+' },
  { jurisdiction: 'Panama', investors: 'Institutions only' },
  { jurisdiction: 'Cayman Islands', investors: 'From 1,000 USDC' },
  { jurisdiction: 'British Virgin Islands', investors: 'From 1,000 USDC' },
  { jurisdiction: 'Bermuda', investors: 'From 1,000 USDC' },
  { jurisdiction: 'Jersey', investors: 'From 1,000 USDC' },
  { jurisdiction: 'Guernsey', investors: 'From 1,000 USDC' },
] as const;

const PIONEERS_INFO = 'First to know when your jurisdiction is added, and first in line for Corda rewards.';

type KycTokenResponse = {
  token?: string;
  email?: string | null;
  error?: string;
  errorId?: string;
};

export function EntryGate({ children }: { children?: React.ReactNode }) {
  const {
    ready: walletReady,
    connected: walletConnected,
    connecting: walletConnecting,
    disconnecting: walletDisconnecting,
    clearAccessDenied,
    connect: connectWallet,
    signOut,
  } = useWallet();
  const {
    ready: agreementsReady,
    authenticated: privyAuthenticated,
    hasAccepted: agreementAccepted,
    accept: acceptAgreement,
    syncing: agreementsSyncing,
  } = useAgreements();
  const termsAccepted = agreementAccepted('terms');
  const [submitting, setSubmitting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  // Declining is local to this page view and records nothing, so the next
  // visit shows the terms again.
  const [termsDeclined, setTermsDeclined] = useState(false);
  const [leaving, setLeaving] = useState<'home' | 'login' | null>(null);
  // A second click while the sign-out is in flight would race the redirect.
  const leavingRef = useRef(false);

  // Privy DID, sent to the KYC token route so the Sumsub applicant's
  // externalUserId is `{did}-{vault}` (the curator webhook's join key).
  const { user } = useUser();
  const { profile, error: profileError, refresh: refreshProfile, apply: applyProfile } = useInvestorProfile();
  const { getAccessToken } = usePrivy();
  const noWallet = useNoWallet();
  // Read by the timers below. Privy does not promise these keep their identity
  // across renders, and as dependencies they would restart the intervals.
  const getAccessTokenRef = useRef(getAccessToken);
  const refreshProfileRef = useRef(refreshProfile);
  useEffect(() => {
    getAccessTokenRef.current = getAccessToken;
    refreshProfileRef.current = refreshProfile;
  }, [getAccessToken, refreshProfile]);

  const [showSumsub, setShowSumsub] = useState(false);
  const [sumsubToken, setSumsubToken] = useState<string | null>(null);
  // The level the open widget runs under; its expirationHandler re-mints for it.
  const [sumsubSubject, setSumsubSubject] = useState<KycSubjectType | null>(null);
  const [sumsubEmail, setSumsubEmail] = useState<string | null>(null);
  const [sumsubError, setSumsubError] = useState<string | null>(null);
  // The WebSDK reads its props once at mount, so a retry has to remount it.
  const [sumsubAttempt, setSumsubAttempt] = useState(0);
  // When the widget's current token was minted, renewals included.
  const sumsubTokenMintedAtRef = useRef<number | null>(null);
  // Sumsub's own view of the applicant, read through /api/kyc/status. Null
  // until the first read answers; never inferred from a widget event.
  const [reviewStatus, setReviewStatus] = useState<KycReviewStatus | null>(null);
  // A final rejection for an unserved jurisdiction, not a failed identity check.
  const [jurisdictionRejected, setJurisdictionRejected] = useState(false);
  // Localnet only (KYC_MOCK): set by the mock "Start KYC" button so the KYC
  // step is still shown and enforced, but completable without a real Sumsub
  // widget or the curator whitelist webhook (neither runs locally).
  const [mockKycApproved, setMockKycApproved] = useState(false);

  // KYC approval is an active vault_access row for this vault in the investor
  // records, written by the curator backend's Sumsub webhook and read through
  // /v1/auth/me. The vault pubkey (the whitelist key) is derived server-side
  // and supplied via the root loader — VAULT_ID isn't baked into the browser
  // bundle, so the client can't derive the PDA itself. On localnet the mock
  // button is the only approval path.
  const rootData = useRouteLoaderData('root') as
    | {
        publicConfig?: {
          vaultAddress?: string | null;
          investorBackendUrl?: string | null;
        };
      }
    | undefined;
  const vault = rootData?.publicConfig?.vaultAddress ?? '';
  const investorBackendUrl = rootData?.publicConfig?.investorBackendUrl ?? '';
  const chosenSubjectType = profile?.kycSubjectType ?? null;
  const kycApproved = mockKycApproved || (!!vault && (profile?.whitelistedVaults ?? []).includes(vault));

  // Persist the localnet mock-KYC pass per DID+vault so it survives reloads and
  // navigation — a plain useState would reset and drop the gate back to KYC.
  // (Real KYC persists in the investor records; the mock has no webhook.)
  const mockKycKey = KYC_MOCK && user?.id && vault ? `corda-kyc-mock:${user.id}:${vault}` : null;
  useEffect(() => {
    if (mockKycKey && typeof window !== 'undefined' && window.localStorage.getItem(mockKycKey) === '1') {
      setMockKycApproved(true);
    }
  }, [mockKycKey]);
  const approveMockKyc = useCallback(() => {
    setMockKycApproved(true);
    if (mockKycKey && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(mockKycKey, '1');
      } catch {
        /* storage blocked — ignore */
      }
    }
  }, [mockKycKey]);

  const [kycStarting, setKycStarting] = useState<KycSubjectType | null>(null);
  const [waitlist, setWaitlist] = useState<'idle' | 'joining' | 'joined' | 'error'>('idle');

  const joinPioneers = useCallback(async () => {
    if (waitlist === 'joining' || waitlist === 'joined') {
      return;
    }
    setWaitlist('joining');
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new Error('Cannot join the waitlist: no Privy session');
      await joinWaitlist(accessToken, investorBackendUrl);
      setWaitlist('joined');
      track('pioneers_joined');
    } catch (e) {
      console.error('Failed to join the Corda pioneers waitlist', e);
      setWaitlist('error');
    }
  }, [getAccessToken, investorBackendUrl, waitlist]);

  /** Re-reads the real review status. Widget events, Back and the poll all go
   *  through here, so no screen is reached by guessing. */
  const refreshReviewStatus = useCallback(async () => {
    if (KYC_MOCK || !chosenSubjectType) {
      setReviewStatus('none');
      return;
    }
    try {
      const accessToken = await getAccessTokenRef.current();
      if (!accessToken) return;
      const review = await fetchKycReviewStatus(chosenSubjectType, accessToken);
      setReviewStatus(review.status);
      setJurisdictionRejected(review.jurisdictionRejected);
    } catch (e) {
      console.warn('Could not read the KYC review status', e);
      setReviewStatus('unknown');
    }
  }, [chosenSubjectType]);

  /** Mints a Sumsub WebSDK token. Also the widget's expirationHandler: the
   *  token lives an hour and the same userId resumes the same applicant. */
  const fetchKycToken = useCallback(
    async (subject: KycSubjectType) => {
      // The DID is not sent: the route reads it from this token.
      const accessToken = await getAccessToken();
      if (!accessToken) {
        throw new Error('Cannot start KYC: no Privy session');
      }
      const res = await fetch(`/api/kyc/token?subject=${subject}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = (await res.json().catch(() => null)) as KycTokenResponse | null;
      if (!res.ok) {
        // The route answers with a machine code and an errorId, never a description.
        throw new Error(
          'We could not start identity verification. Please try again, or contact support' + (data?.errorId ? ` quoting reference ${data.errorId}.` : '.')
        );
      }
      if (!data?.token) {
        throw new Error('KYC token response did not include a token.');
      }
      sumsubTokenMintedAtRef.current = Date.now();
      return {
        token: data.token,
        email: typeof data.email === 'string' ? data.email : null,
      };
    },
    [getAccessToken]
  );

  /** Records the choice before minting a token, so the applicant Sumsub
   *  creates and the type we hold cannot disagree. */
  const startKyc = useCallback(
    async (subject: KycSubjectType, reopened = false) => {
      // Localnet/CI: no Sumsub, no webhook, no Privy user to record against.
      if (KYC_MOCK) {
        approveMockKyc();
        return;
      }
      setKycStarting(subject);
      setShowSumsub(true);
      setSumsubError(null);
      setSumsubToken(null);
      setSumsubEmail(null);
      setSumsubSubject(subject);
      setSumsubAttempt((attempt) => attempt + 1);
      try {
        const accessToken = await getAccessToken();
        if (!accessToken) {
          throw new Error('Cannot start KYC: no Privy session');
        }
        await recordKycSubjectType(subject, accessToken, investorBackendUrl);
        applyProfile({ kycSubjectType: subject });
        const { token, email } = await fetchKycToken(subject);
        setSumsubToken(token);
        setSumsubEmail(email);
        if (!reopened) track('kyc_started', { kyc_subject: subject }, { kyc_subject: subject });
      } catch (e) {
        console.error('Failed to start identity verification', e);
        track('kyc_start_failed', { kyc_subject: subject });
        setSumsubError(e instanceof Error ? e.message : 'Failed to initialize identity verification.');
      } finally {
        setKycStarting(null);
      }
    },
    [applyProfile, approveMockKyc, fetchKycToken, getAccessToken, investorBackendUrl]
  );

  // On arrival, and again once a verification type has been recorded.
  useEffect(() => {
    if (!privyAuthenticated || kycApproved) return;
    void refreshReviewStatus();
  }, [privyAuthenticated, kycApproved, refreshReviewStatus]);

  // Under review: re-read until Sumsub reaches an answer.
  useEffect(() => {
    if (reviewStatus !== 'pending') return;
    const id = setInterval(() => void refreshReviewStatus(), REVIEW_POLL_MS);
    return () => clearInterval(id);
  }, [reviewStatus, refreshReviewStatus]);

  // Approved: re-read the profile until the curator's vault_access grant
  // lands, which is what opens the gate.
  useEffect(() => {
    if (reviewStatus !== 'approved' || kycApproved) return;
    const id = setInterval(() => void refreshProfileRef.current(), WHITELIST_POLL_MS);
    return () => clearInterval(id);
  }, [reviewStatus, kycApproved]);

  // Which outcome screen the investor actually saw. The server's kyc_reviewed
  // says what Sumsub decided; this says the investor came back and read it.
  // Mirrors the render path below, so it stays quiet while the terms card,
  // the Sumsub widget or a loading state is on screen instead.
  const kycStatusScreen =
    !termsDeclined &&
    !showSumsub &&
    walletReady &&
    agreementsReady &&
    !agreementsSyncing &&
    termsAccepted &&
    privyAuthenticated &&
    !kycApproved &&
    (reviewStatus === 'rejected' || reviewStatus === 'pending' || reviewStatus === 'approved')
      ? reviewStatus
      : null;
  useEffect(() => {
    if (kycStatusScreen) {
      track('kyc_status_seen', { status: kycStatusScreen, jurisdiction_rejected: jurisdictionRejected });
    }
  }, [kycStatusScreen, jurisdictionRejected]);

  // A final rejection ends the flow. A retry does not: Sumsub asks for the
  // missing document inside the widget, so that stays open.
  useEffect(() => {
    if (reviewStatus === 'rejected') setShowSumsub(false);
  }, [reviewStatus]);

  const closeSumsub = useCallback(() => {
    setShowSumsub(false);
    setSumsubError(null);
    setSumsubToken(null);
    void refreshReviewStatus();
  }, [refreshReviewStatus]);

  // Sumsub's last screen says "You may close this page" but the widget
  // has no way to (PROT-4097).
  const sumsubDone = reviewStatus === 'pending' || reviewStatus === 'approved';

  // Close a finished widget before its token runs out, so an investor who left
  // it open comes back to our status screen and not Sumsub's "Verification
  // expired" (PROT-4136). The timer covers an open tab. Timers in a hidden tab
  // or a sleeping laptop can fire late, so the check runs again when the tab is
  // shown. Mid-flow the widget stays: the investor may still be filling it in.
  useEffect(() => {
    const mintedAt = sumsubTokenMintedAtRef.current;
    if (!showSumsub || !sumsubToken || !sumsubDone || mintedAt === null) return;
    const closeAt = mintedAt + SUMSUB_TOKEN_TTL_SECONDS * 1000 - SUMSUB_CLOSE_BEFORE_EXPIRY_MS;
    const closeIfExpiring = () => {
      if (Date.now() >= closeAt) closeSumsub();
    };
    const timer = setTimeout(closeIfExpiring, Math.max(0, closeAt - Date.now()));
    const onVisible = () => {
      if (document.visibilityState === 'visible') closeIfExpiring();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [showSumsub, sumsubToken, sumsubDone, closeSumsub]);

  // The WebSDK builds its iframe with scrolling="no" and relies on resizing it
  // to fit. When that falls short the rest of the form is clipped with no way
  // to reach it, and the wheel scrolls the page behind instead (PROT-4004).
  // Without the attribute the iframe scrolls whatever does not fit.
  const sumsubContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sumsubContainerRef.current?.querySelector('iframe')?.removeAttribute('scrolling');
  }, [showSumsub, sumsubToken, sumsubError, sumsubAttempt]);

  // Never blocks on a missing extension.
  const handleConnectWallet = useCallback(async () => {
    setWalletError(null);
    clearAccessDenied();
    try {
      await connectWallet();
      track('wallet_connected');
    } catch (err) {
      track('wallet_connect_failed');
      setWalletError(err instanceof Error ? err.message : 'Wallet connection failed');
    }
  }, [clearAccessDenied, connectWallet, noWallet]);

  const handleUseDifferentEmail = useCallback(async () => {
    setWalletError(null);
    await signOut();
  }, [signOut]);

  useEffect(() => {
    if (walletConnected) setWalletError(null);
  }, [walletConnected]);

  const handleBackToHome = useCallback(async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving('home');
    await signOutAndLeave({ signOut });
  }, [signOut]);

  // The terms are asked before sign-in, so a declined investor who comes back
  // meets them again rather than the sign-in screen. Returning to /login is
  // what makes the card's "sign in again" actually possible.
  const handleSignInAgain = useCallback(async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving('login');
    await signOutAndLeave({ signOut, to: '/login' });
  }, [signOut]);

  const acceptTerms = async () => {
    setSubmitting(true);
    try {
      await acceptAgreement('terms');
      track('terms_accepted');
    } finally {
      setSubmitting(false);
    }
  };

  // Checked before the readiness and login steps: the sign-out it triggers
  // drops Privy authentication, which would otherwise send the page to /login
  // before it leaves.
  if (termsDeclined) {
    return (
      <Backdrop>
        <TermsDeclinedCard
          onBackToHome={() => void handleBackToHome()}
          backToHomeLabel={leaving === 'home' ? 'Signing out…' : undefined}
          onSignInAgain={() => void handleSignInAgain()}
          signInAgainLabel={leaving === 'login' ? 'Signing out…' : undefined}
          busy={leaving !== null}
        />
      </Backdrop>
    );
  }

  // The WebSDK starts over whenever it remounts, losing whatever the current
  // step held (PROT-4006), so once open it sits above the readiness and sync
  // checks below: a session refresh can drop those for a moment. It closes
  // for a sign-out only once Privy is ready and says there is no session.
  if (showSumsub && !kycApproved && !(agreementsReady && !privyAuthenticated)) {
    // The level the failed attempt ran under, so a retry resumes the same
    // applicant rather than creating a second one.
    const retrySubject = sumsubSubject ?? chosenSubjectType;
    return (
      <Backdrop>
        <div className='w-full max-w-[600px] bg-white dark:bg-surface-primary-panel rounded-xl p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain relative animate-corda-fade-in'>
          <button
            type='button'
            onClick={closeSumsub}
            className='inline-flex items-center gap-1.5 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary transition-colors'
          >
            <ChevronLeft className='w-4 h-4' />
            Back
          </button>

          <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-6 text-center mt-2'>Identity Verification</h2>

          {sumsubError ? (
            <div className='flex flex-col items-center justify-center py-12 gap-4 text-center'>
              <AlertTriangle className='w-10 h-10 text-semantic-error dark:text-semantic-error' />
              <p className='font-display text-label-md text-text-black dark:text-text-primary max-w-[400px]'>{sumsubError}</p>
              {retrySubject ? (
                <SplitButton
                  label={kycStarting ? 'Starting…' : 'Try again'}
                  icon='→'
                  onClick={() => void startKyc(retrySubject)}
                  loading={kycStarting !== null}
                  disabled={kycStarting !== null}
                />
              ) : null}
              {import.meta.env.DEV && (
                <div className='mt-4 flex gap-3'>
                  <SplitButton label='Bypass KYC (Dev Only)' variant='outlined' onClick={approveMockKyc} />
                </div>
              )}
            </div>
          ) : !sumsubToken ? (
            <div className='flex flex-col items-center justify-center py-12 gap-4'>
              <Spinner size='lg' />
              <p className='font-display text-label-md text-text-gray dark:text-text-secondary'>Preparing secure session…</p>
            </div>
          ) : (
            <div ref={sumsubContainerRef} className='w-full min-h-[400px]'>
              <SumsubWebSdk
                key={sumsubAttempt}
                accessToken={sumsubToken}
                // The SDK reads its props once at mount, so this closes over
                // the subject the widget opened with.
                expirationHandler={async () => {
                  if (!sumsubSubject) throw new Error('No KYC session to renew');
                  return (await fetchKycToken(sumsubSubject)).token;
                }}
                config={{ lang: 'en', ...(sumsubEmail ? { email: sumsubEmail } : {}) }}
                options={{ addViewportTag: false, adaptIframeHeight: true }}
                onMessage={(type: string, payload: any) => {
                  console.log('Sumsub message:', type, payload);
                  // Only ever a reason to re-read /api/kyc/status. A
                  // jurisdiction workflow submits its routing level and then
                  // hands the applicant to the level it routed them to, so
                  // onApplicantSubmitted here does not mean the investor
                  // submitted anything (PROT-3908).
                  if (type === 'idCheck.onApplicantSubmitted' || type === 'idCheck.onApplicantStatusChanged' || payload?.reviewStatus === 'completed') {
                    void refreshReviewStatus();
                  }
                }}
                onError={(err: any) => {
                  console.error('Sumsub error:', err);
                  setSumsubError('Identity verification could not be loaded.');
                }}
              />
              {sumsubDone ? (
                <div className='mt-6 flex justify-center'>
                  <SplitButton label='Continue' icon='→' onClick={closeSumsub} />
                </div>
              ) : null}
            </div>
          )}
        </div>
      </Backdrop>
    );
  }

  // Privy must finish restoring the session and the gate decides from the
  // investor profile. This also keeps the server/pending provider from
  // briefly rendering an unauthenticated or legal state.
  if (!walletReady || !agreementsReady) {
    if (profileError !== null) {
      return (
        <Backdrop>
          <EntryFlowCard
            title='Account unavailable'
            description={
              profileError === 503
                ? 'Our records service is temporarily unavailable. Retrying every 10 seconds.'
                : `We could not load your account (error ${profileError}). Retrying every 10 seconds.`
            }
            icon={<Spinner size='lg' />}
          >
            <button type='button' onClick={handleUseDifferentEmail} className='font-display text-label-md underline text-text-black dark:text-text-primary'>
              Sign out
            </button>
          </EntryFlowCard>
        </Backdrop>
      );
    }
    return null;
  }

  // A browser acceptance made before sign-in is being copied to the Privy
  // user; hold here rather than flash the terms again.
  if (agreementsSyncing) {
    return (
      <Backdrop>
        <EntryFlowCard
          title='Saving your acceptance'
          description='Recording your acceptance of the Terms of Service and Privacy Notice on your account.'
          icon={<Spinner size='lg' />}
        />
      </Backdrop>
    );
  }

  // Terms come first, before the Privy email modal. Signed out, acceptance is
  // read from this browser; signed in, from the investor profile
  // (a pre-sign-in acceptance is copied there above). Version bumps
  // intentionally require re-acceptance.
  if (!termsAccepted) {
    return (
      <Backdrop>
        <TermsConsentCard
          submitting={submitting}
          onAccept={() => void acceptTerms()}
          onDecline={() => {
            track('terms_declined');
            setTermsDeclined(true);
          }}
        />
      </Backdrop>
    );
  }

  // Email login is the first authenticated onboarding step. The external
  // wallet is linked only after KYC so the curator webhook can associate the
  // wallet with this email-authenticated Privy DID.
  // Sign-in has its own URL, so nothing on this page sits under a sign-in
  // modal. Protected pages already redirect on the server when the session
  // cookie is missing; this catches a Privy session that ends while the page
  // is open, or one the cookie outlived.
  if (!privyAuthenticated) {
    return <RedirectToLogin />;
  }

  if (!kycApproved) {
    if (reviewStatus === 'rejected') {
      return (
        <Backdrop>
          <EntryFlowCard
            title='KYC Rejected'
            description={
              jurisdictionRejected
                ? "Corda isn't available in your jurisdiction yet. If you opted in, we'll email you when it is."
                : 'We were unable to verify your identity.'
            }
            icon={
              <div className='w-12 h-12 rounded-full bg-semantic-error-bg flex items-center justify-center'>
                <XCircle className='w-6 h-6 text-semantic-error' />
              </div>
            }
          >
            <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
              If you need help,{' '}
              <a href={`mailto:${ONBOARDING_SUPPORT_CONTACT_EMAIL}`} className='text-brand-orange hover:underline'>
                contact support
              </a>
            </p>
          </EntryFlowCard>
        </Backdrop>
      );
    }

    // Submitted and under review, or passed with the curator webhook's
    // whitelist write still to land. Both are waits with nothing to do.
    if (reviewStatus === 'pending' || reviewStatus === 'approved') {
      const passed = reviewStatus === 'approved';
      // Only Sumsub's widget lists the associated parties and their links (PROT-4229).
      const awaitingParties = !passed && chosenSubjectType === 'company';
      return (
        <Backdrop>
          <EntryFlowCard
            title={passed ? 'Verification Approved' : 'KYC Verification Submitted'}
            icon={
              <div className='w-12 h-12 rounded-full bg-semantic-warning-bg flex items-center justify-center'>
                <Clock className='w-6 h-6 text-semantic-warning' />
              </div>
            }
          >
            <QuickDetailChip label={passed ? 'Finalising Access' : 'KYC Verification Pending'} variant='warning' size='md' className='mb-2' />
            <p className='font-display text-label-md text-text-gray dark:text-text-secondary leading-normal max-w-[300px] mb-3'>
              {passed
                ? 'Your identity has been verified. We are finishing setting up your access.'
                : awaitingParties
                  ? 'Your business verification completes once every associated party has verified their identity.'
                  : 'Your verification is being reviewed. This usually takes a few minutes.'}
            </p>
            {awaitingParties ? (
              <SplitButton
                label={kycStarting ? 'Opening…' : 'View associated parties'}
                icon='→'
                onClick={() => void startKyc('company', true)}
                loading={kycStarting !== null}
                disabled={kycStarting !== null}
                className='mb-3'
              />
            ) : (
              <Spinner size='md' className='mb-3' />
            )}
            <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
              If you need help,{' '}
              <a href={`mailto:${ONBOARDING_SUPPORT_CONTACT_EMAIL}`} className='text-brand-orange hover:underline'>
                contact support
              </a>
            </p>
          </EntryFlowCard>
        </Backdrop>
      );
    }

    return (
      <Backdrop>
        <EntryFlowCard
          title=''
          icon={<img src='/icons/corda.svg' alt='Corda' width={40} height={40} />}
          className='max-h-[90dvh] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain'
        >
          <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-2'>Welcome to Corda</h2>
          <p className='font-display text-label-md text-text-gray dark:text-text-secondary leading-normal mb-6 max-w-[320px]'>
            Corda is expanding to every jurisdiction and investor type, starting with these below. Not listed yet? Join the Corda pioneers.
          </p>
          <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-xl p-5 w-full mb-3 text-left'>
            <p className='font-display font-medium text-label-md text-text-black dark:text-text-primary mb-3'>Eligible jurisdictions</p>
            <dl className='grid grid-cols-[auto_1fr] gap-x-4 divide-y divide-border-med dark:divide-white/20 font-display text-label-sm'>
              {ELIGIBLE_JURISDICTIONS.map(({ jurisdiction, investors }) => (
                <div key={jurisdiction} className='grid grid-cols-subgrid col-span-2 py-0.5 first:pt-0 last:pb-0'>
                  <dt className='text-text-tertiary'>{jurisdiction}</dt>
                  <dd className='text-right text-text-secondary'>{investors}</dd>
                </div>
              ))}
            </dl>
            <p className='font-display text-xs text-text-tertiary mt-3'>Not available to US persons. More countries to follow.</p>
          </div>
          {/* Chosen here because Sumsub cannot offer both in one flow. */}
          <div className='flex flex-col gap-3 w-full'>
            <KycReviewStartNotice />
            <SplitButton
              label={kycStarting === 'individual' ? 'Starting…' : chosenSubjectType === 'individual' ? 'Continue as an individual' : 'Verify as an individual'}
              icon='→'
              onClick={() => void startKyc('individual')}
              size='full'
              loading={kycStarting === 'individual'}
              disabled={submitting || kycStarting !== null}
            />
            <SplitButton
              label={kycStarting === 'company' ? 'Starting…' : chosenSubjectType === 'company' ? 'Continue as a business' : 'Verify as a business'}
              icon='→'
              variant='outlined'
              onClick={() => void startKyc('company')}
              size='full'
              loading={kycStarting === 'company'}
              disabled={submitting || kycStarting !== null}
            />
            <div className='flex flex-col gap-1.5 w-full'>
              <SplitButton
                label={waitlist === 'joined' ? 'You have been added to the Corda pioneers' : 'Not eligible yet? Join the Corda pioneers'}
                leadingIcon={
                  waitlist === 'idle' || waitlist === 'error' ? <InfoIcon infoText={PIONEERS_INFO} side='top' align='left' isFocusable={false} /> : undefined
                }
                variant='outlined'
                size='full'
                className='[&>span]:text-base [&>span]:px-4'
                onClick={joinPioneers}
                loading={waitlist === 'joining'}
                disabled={kycStarting !== null}
              />
              {waitlist === 'error' ? (
                <p role='alert' className='font-display text-label-sm text-semantic-error'>
                  Error adding user to Corda pioneers
                </p>
              ) : null}
            </div>
          </div>
          {/* The Sumsub applicant is keyed to this DID, so a wrong email has
              to be fixed before verification starts. */}
          <div className='flex flex-col items-center gap-1 mt-4'>
            {user?.email?.address ? (
              <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>Signed in as {user.email.address}</p>
            ) : null}
            <button
              type='button'
              onClick={() => void handleUseDifferentEmail()}
              disabled={walletDisconnecting || kycStarting !== null}
              className='font-display text-label-sm text-brand-orange hover:underline disabled:opacity-50'
            >
              Sign in with a different email
            </button>
          </div>
        </EntryFlowCard>
      </Backdrop>
    );
  }

  // KYC done → connect a self-custody browser-extension wallet. The first
  // connection links it to the email DID for whitelisting; later sessions
  // reconnect that existing link without repeating the identity operation.
  if (!walletConnected) {
    return (
      <Backdrop>
        <EntryFlowCard
          title='Connect your wallet'
          description='Connect your browser wallet to finish and start investing.'
          icon={
            <div className='w-12 h-12 rounded-full bg-semantic-success-bg flex items-center justify-center'>
              <CheckCircle className='w-6 h-6 text-semantic-success' />
            </div>
          }
        >
          {walletError ? <p className='font-display text-label-sm text-semantic-error dark:text-semantic-error'>{walletError}</p> : null}
          <SplitButton
            label={walletConnecting ? 'Opening...' : 'Connect Wallet'}
            icon='→'
            onClick={() => void handleConnectWallet()}
            size='full'
            loading={walletConnecting}
            disabled={walletConnecting}
          />
          <div className='flex flex-col items-center gap-1 mt-3'>
            {user?.email?.address ? (
              <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>Signed in as {user.email.address}</p>
            ) : null}
            <button type='button' onClick={() => noWallet?.open()} className='font-display text-label-sm text-brand-orange hover:underline'>
              I don&apos;t have a wallet
            </button>
            <button
              type='button'
              onClick={() => void handleUseDifferentEmail()}
              disabled={walletDisconnecting}
              className='font-display text-label-sm text-brand-orange hover:underline disabled:opacity-50'
            >
              Sign in with a different email
            </button>
          </div>
        </EntryFlowCard>
      </Backdrop>
    );
  }

  return <>{children}</>;
}

/** Covers the page while it navigates to /login, returning here afterwards. */
function RedirectToLogin() {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  useEffect(() => {
    navigate(addRedirectParamToGatePath('/login', `${pathname}${search}${hash}`), { replace: true });
  }, [navigate, pathname, search, hash]);
  return <div className='fixed inset-0 z-50 bg-surface-warm-white dark:bg-surface-base' />;
}

function Backdrop({ children }: { children: React.ReactNode }) {
  // The page behind stays put while the gate is up. The WebSDK's own scrolling
  // also falls back to the window whenever the panel has not been scrolled yet.
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = previous;
    };
  }, []);
  return <div className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center animate-corda-overlay-fade'>{children}</div>;
}
