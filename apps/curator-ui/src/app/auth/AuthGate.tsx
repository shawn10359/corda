import { useEffect, useState, type ReactNode } from 'react';
import { LogIn, ShieldAlert, ShieldCheck } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { SessionProvider } from './SessionContext';
import { fetchSession, hasNoAccess, loginUrl, LOGOUT_PATH, needsSignIn, probeSession, type CuratorSession } from './session';
import { installSessionExpiryHandler, setSignInAvailable } from './sessionExpiry';

installSessionExpiryHandler();

type AuthGateProps = {
  children: ReactNode;
};

/**
 * Requires an Entra sign-in before the curator surfaces render.
 *
 * This is not the access control — the backend refuses what a session does not
 * cover, and it is the only thing that can, since its routes are callable
 * directly. This gate exists so an operator is sent to sign in rather than
 * meeting a wall of 401s, and so the app knows what to show.
 */
export default function AuthGate({ children }: AuthGateProps) {
  const [session, setSession] = useState<CuratorSession | null>(null);

  useEffect(() => {
    let active = true;
    const apply = (result: CuratorSession) => {
      if (!active) return;
      setSignInAvailable(result.ssoEnabled);
      setSession(result);
    };

    fetchSession().then(apply);

    // Re-check when the operator comes back to the tab.
    //
    // The first check is the only one this gate would otherwise make, and the
    // session can end without the page knowing: sessions live in the backend's
    // memory (see its `routes::session_layer`), so every curator-backend deploy
    // ends all of them. A tab that had already rendered keeps its dashboard and
    // turns every panel into a 401, which reads as a broken page rather than a
    // signed-out one.
    //
    // `sessionExpiry` covers the same ground for a tab that is still making
    // requests; this covers the one sitting idle, which is the common state of a
    // dashboard left open. An inconclusive answer changes nothing:
    // `probeSession` reports `null` when the backend could not be reached, and a
    // dropped connection is not a sign-out.
    const recheck = () => {
      probeSession().then((result) => {
        if (result) apply(result);
      });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') recheck();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', recheck);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', recheck);
    };
  }, []);

  // Nothing is rendered until the answer is known: showing the sign-in screen
  // first would flash it at operators who are already signed in.
  if (!session) return null;

  if (needsSignIn(session)) {
    return (
      <AuthScreen heading='Curator access' body='Sign in with your Corda account to continue.'>
        <Button asChild className='h-12 w-full text-sm font-black'>
          <a href={loginUrl()}>
            <LogIn className='size-4' aria-hidden='true' />
            Sign in with Microsoft
          </a>
        </Button>
      </AuthScreen>
    );
  }

  // Authenticated against Entra, but in none of the groups assigned to an app
  // role. Every request would 403, so say what is actually wrong: the fix is a
  // group membership, not another sign-in attempt.
  if (session.ssoEnabled && hasNoAccess(session)) {
    return (
      <AuthScreen
        heading='No access granted'
        body={`${session.username ?? 'Your account'} signed in, but has not been granted a curator role. Ask an administrator to add you to the appropriate group.`}
        tone='warning'
      >
        <Button asChild className='h-12 w-full text-sm font-black' variant='secondary'>
          <a href={LOGOUT_PATH}>Sign out</a>
        </Button>
      </AuthScreen>
    );
  }

  return <SessionProvider value={session}>{children}</SessionProvider>;
}

type AuthScreenProps = {
  body: string;
  children: ReactNode;
  heading: string;
  tone?: 'default' | 'warning';
};

function AuthScreen({ body, children, heading, tone = 'default' }: AuthScreenProps) {
  const Icon = tone === 'warning' ? ShieldAlert : ShieldCheck;
  return (
    <main className='min-h-screen bg-[#151515] text-white'>
      <div className='mx-auto flex min-h-screen w-full max-w-[440px] flex-col justify-center px-6 py-10'>
        <div className='mb-8 flex items-center gap-3'>
          <div className='grid size-10 place-items-center rounded-[8px] bg-[#ff5637]'>
            <Icon className='size-5' aria-hidden='true' />
          </div>
          <div>
            <p className='m-0 text-xs font-black uppercase tracking-[0.14em] text-white/45'>Corda</p>
            <h1 className='m-0 text-[22px] font-black leading-7 text-white'>{heading}</h1>
          </div>
        </div>

        <p className='m-0 mb-6 text-sm leading-6 text-white/60'>{body}</p>

        {children}
      </div>
    </main>
  );
}
