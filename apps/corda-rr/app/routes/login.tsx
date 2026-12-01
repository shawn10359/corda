import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useRouteLoaderData, useSearchParams } from 'react-router';
import { CheckCircle, XCircle } from 'lucide-react';
import { usePrivy } from '@privy-io/react-auth';
import { EntryFlowCard } from '@/components/vault/EntryFlowCard';
import { SplitButton } from '@/components/ui/SplitButton';
import { Spinner } from '@/components/ui/Spinner';
import { useWallet } from '@/components/providers/WalletProvider';
import { useAgreements } from '@/components/providers/AgreementsProvider';
import { isLoginModalDismissal } from '@/components/providers/privyWalletSelection';
import { getSafeRedirectPath, REDIRECT_QUERY_PARAM } from '@/lib/redirect-to';
import { syncSessionCookie } from '@/lib/session-sync';
import { SUPPORT_CONTACT_EMAIL } from '@/lib/legal-config';

export const meta = () => [{ title: 'Sign in — Corda Protocol' }];

/** Waits between session-cookie attempts; a brand-new token can be refused for a moment. */
const SYNC_RETRY_DELAYS_MS = [1_000, 2_000];
/** After this long signed in but still on the spinner, offer a refresh instead of waiting on. */
const SIGN_IN_TIMEOUT_MS = 15_000;

/**
 * The sign-in page. Its own URL, rather than a modal over a protected page, so
 * nothing protected is rendered (or in the DOM) for a visitor who is not signed in.
 *
 * Deliberately no loader-side redirect for a signed-in visitor: the session cookie
 * can outlive a Privy session that ended in another tab, and the protected page
 * would send them straight back here. The browser decides once Privy is ready —
 * it mints the session cookie from the live Privy session, then leaves for
 * `redirectTo`.
 */
export default function LoginPage() {
  const [params] = useSearchParams();
  const redirectTo = getSafeRedirectPath(params.get(REDIRECT_QUERY_PARAM), { fallback: '/vault', sender: '/login' });
  const navigate = useNavigate();
  const location = useLocation();

  const { ready: walletReady, connecting, disconnecting, accessDenied, clearAccessDenied, connect, signOut } = useWallet();
  const { ready: agreementsReady, authenticated } = useAgreements();
  const { getAccessToken } = usePrivy();
  const rootData = useRouteLoaderData('root') as { publicConfig?: { privyAppId?: string | null } } | undefined;
  // Without Privy (local dev on the mock providers) there is no token to
  // exchange, and the protected loaders do not check for a session.
  const privyEnabled = !!rootData?.publicConfig?.privyAppId;

  const [loginError, setLoginError] = useState<string | null>(null);
  const [sessionFailed, setSessionFailed] = useState(false);

  const ready = walletReady && agreementsReady;

  const waiting = authenticated && !sessionFailed && !accessDenied;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSessionFailed(true), SIGN_IN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  useEffect(() => {
    if (!ready || !authenticated || sessionFailed) return;
    let cancelled = false;
    void (async () => {
      if (privyEnabled) {
        const exp = await syncWithRetry(getAccessToken, () => cancelled);
        if (cancelled) return;
        // Leaving without a cookie would only bounce back here.
        if (exp === null) {
          setSessionFailed(true);
          return;
        }
      }
      navigate(redirectTo, { replace: true });
    })();
    return () => {
      cancelled = true;
    };
    // A protected page that finds no cookie sends the investor back to this same URL, so only
    // the location key shows it is another visit that must sync again.
  }, [ready, authenticated, sessionFailed, privyEnabled, getAccessToken, navigate, redirectTo, location.key]);

  // Never blocks on a missing extension: unauthenticated, this opens the email login.
  const handleSignIn = useCallback(async () => {
    setLoginError(null);
    clearAccessDenied();
    try {
      await connect();
    } catch (err) {
      if (isLoginModalDismissal(err)) return;
      setLoginError(err instanceof Error ? err.message : 'Sign-in failed');
    }
  }, [clearAccessDenied, connect]);

  const handleUseDifferentEmail = useCallback(async () => {
    // Signed out first, so the cleared error does not start another sync for this account.
    await signOut();
    setSessionFailed(false);
  }, [signOut]);

  let content: React.ReactNode;
  if (!ready && !(authenticated && sessionFailed)) {
    content = <Spinner size='lg' />;
  } else if (accessDenied) {
    content = (
      <EntryFlowCard
        title='Access restricted'
        description="This account isn't on the approved access list for Corda. If you think this is a mistake, contact support."
        icon={
          <div className='w-12 h-12 rounded-full bg-semantic-error-bg flex items-center justify-center'>
            <XCircle className='w-6 h-6 text-semantic-error' />
          </div>
        }
      >
        <SplitButton
          label={connecting ? 'Opening...' : 'Try a different account'}
          icon='→'
          onClick={() => void handleSignIn()}
          size='full'
          loading={connecting}
          disabled={connecting}
        />
        <p className='font-display text-label-sm text-text-gray dark:text-text-secondary mt-3'>
          Need help?{' '}
          <a href={`mailto:${SUPPORT_CONTACT_EMAIL}`} className='text-brand-orange hover:underline'>
            contact support
          </a>
          .
        </p>
      </EntryFlowCard>
    );
  } else if (authenticated && sessionFailed) {
    content = (
      <EntryFlowCard
        title='We could not sign you in'
        description='Something went wrong while setting up your account. Please refresh the page to continue.'
        icon={
          <div className='w-12 h-12 rounded-full bg-semantic-error-bg flex items-center justify-center'>
            <XCircle className='w-6 h-6 text-semantic-error' />
          </div>
        }
      >
        <SplitButton
          label='Try again'
          icon='→'
          // A fresh page load is what gets investors through; retrying in place does not.
          onClick={() => window.location.reload()}
          size='full'
        />
        <button
          type='button'
          onClick={() => void handleUseDifferentEmail()}
          disabled={disconnecting}
          className='font-display text-label-sm text-brand-orange hover:underline disabled:opacity-50 mt-3'
        >
          Sign in with a different email
        </button>
      </EntryFlowCard>
    );
  } else if (authenticated) {
    content = <Spinner size='lg' />;
  } else {
    content = (
      <>
        <OpenOnce run={handleSignIn} />
        <EntryFlowCard
          title='Sign in to continue'
          description="Verify your email to begin identity verification. You'll connect your wallet afterwards."
          icon={
            <div className='w-12 h-12 rounded-full bg-semantic-success-bg flex items-center justify-center'>
              <CheckCircle className='w-6 h-6 text-semantic-success' />
            </div>
          }
        >
          {loginError ? <p className='font-display text-label-sm text-semantic-error dark:text-semantic-error'>{loginError}</p> : null}
          <SplitButton
            label={connecting ? 'Opening...' : 'Continue with email'}
            icon='→'
            onClick={() => void handleSignIn()}
            size='full'
            loading={connecting}
            disabled={connecting}
          />
        </EntryFlowCard>
      </>
    );
  }

  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col items-center justify-center gap-8 px-4 py-16'>
      <img src='/icons/corda-logo.svg' alt='Corda' width={69} height={16} className='dark:invert' />
      {content}
    </div>
  );
}

async function syncWithRetry(getAccessToken: () => Promise<string | null>, cancelled: () => boolean): Promise<number | null> {
  for (let attempt = 0; ; attempt++) {
    const exp = await syncSessionCookie(getAccessToken).catch(() => null);
    if (exp !== null || cancelled() || attempt >= SYNC_RETRY_DELAYS_MS.length) return exp;
    await new Promise((resolve) => setTimeout(resolve, SYNC_RETRY_DELAYS_MS[attempt]));
  }
}

/** Runs on mount and never again, so dismissing what it opened is final. */
function OpenOnce({ run }: { run: () => void | Promise<void> }) {
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    void run();
  }, [run]);
  return null;
}
