import { useEffect } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { clearSessionCookie, renewDelayMs, syncSessionCookie } from '@/lib/session-sync';

/**
 * Mirrors the Privy session into the server's session cookie: minted once Privy restores or
 * signs in a user, renewed before each access token expires (getAccessToken refreshes it), and
 * cleared once Privy has no session. Must render inside <PrivyProvider>.
 */
export function SessionCookieSync() {
  const { ready, authenticated, getAccessToken } = usePrivy();

  useEffect(() => {
    if (!ready) return;
    if (!authenticated) {
      void clearSessionCookie();
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const renew = async () => {
      clearTimeout(timer);
      let exp: number | null = null;
      try {
        exp = await syncSessionCookie(getAccessToken);
      } catch (error) {
        console.warn('[session] cookie renewal failed', error);
      }
      if (!cancelled) timer = setTimeout(() => void renew(), renewDelayMs(exp));
    };
    // Timers are throttled in background tabs; catch up as soon as the tab is back.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void renew();
    };

    void renew();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, authenticated, getAccessToken]);

  return null;
}
