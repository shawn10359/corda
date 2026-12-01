/** The signed-in investor's record (`GET /v1/auth/me`), loaded once per DID and retried until it lands. */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePrivy, useUser } from '@privy-io/react-auth';
import { normalizeBaseUrl } from '@/lib/investor-backend';
import { fetchInvestorProfile, InvestorProfileError, type InvestorProfile } from '@/lib/investor-records';

export type InvestorProfileContextValue = {
  ready: boolean;
  profile: InvestorProfile | null;
  /** HTTP status of the last failed load (0 for a network error); null after a success. */
  error: number | null;
  refresh: () => Promise<InvestorProfile | null>;
  apply: (patch: Partial<Pick<InvestorProfile, 'terms' | 'kycSubjectType'>>) => void;
};

export const RETRY_MS = 10_000;

const InvestorProfileContext = createContext<InvestorProfileContextValue | null>(null);

const INERT: InvestorProfileContextValue = {
  ready: true,
  profile: null,
  error: null,
  refresh: async () => null,
  apply: () => {},
};

export function InvestorProfileProvider({ children, backendUrl }: { children: ReactNode; backendUrl?: string }) {
  const { ready: privyReady, authenticated, getAccessToken } = usePrivy();
  const { user } = useUser();
  const did = authenticated ? (user?.id ?? null) : null;
  const resolvedBackendUrl = useMemo(() => normalizeBaseUrl(backendUrl), [backendUrl]);

  // Privy does not promise `getAccessToken` keeps its identity across renders;
  // as a dependency it would restart every load.
  const getAccessTokenRef = useRef(getAccessToken);
  useEffect(() => {
    getAccessTokenRef.current = getAccessToken;
  }, [getAccessToken]);
  const didRef = useRef(did);
  didRef.current = did;

  const [held, setHeld] = useState<{
    did: string;
    profile: InvestorProfile;
  } | null>(null);
  const [error, setError] = useState<number | null>(null);
  const inFlight = useRef<Promise<InvestorProfile | null> | null>(null);

  const profile = held?.did === did ? held.profile : null;
  const ready = privyReady && (!did || profile !== null);

  const refresh = useCallback(async (): Promise<InvestorProfile | null> => {
    if (!did) return null;
    if (inFlight.current) return inFlight.current;

    const run = (async () => {
      try {
        const loaded = await fetchInvestorProfile(() => getAccessTokenRef.current(), resolvedBackendUrl);
        // An answer for a previous DID neither sets `held` nor counts as a load.
        if (loaded.did !== didRef.current) return null;
        setHeld({ did: loaded.did, profile: loaded });
        setError(null);
        return loaded;
      } catch (e) {
        if (didRef.current !== did) return null;
        setError(e instanceof InvestorProfileError ? e.status : 0);
        console.warn('[investor-records] could not load the investor profile:', e);
        return null;
      }
    })();
    inFlight.current = run;
    void run.finally(() => {
      if (inFlight.current === run) inFlight.current = null;
    });
    return run;
  }, [did, resolvedBackendUrl]);

  useEffect(() => {
    if (!did) {
      setHeld(null);
      setError(null);
      return;
    }
    inFlight.current = null;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      void refresh().then((p) => {
        if (!cancelled && !p) timer = setTimeout(attempt, RETRY_MS);
      });
    };
    attempt();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [did, refresh]);

  const apply = useCallback(
    (patch: Partial<Pick<InvestorProfile, 'terms' | 'kycSubjectType'>>) => {
      setHeld((c) => (c && c.did === did ? { did, profile: { ...c.profile, ...patch } } : c));
    },
    [did]
  );

  const value = useMemo<InvestorProfileContextValue>(() => ({ ready, profile, error, refresh, apply }), [ready, profile, error, refresh, apply]);

  return <InvestorProfileContext.Provider value={value}>{children}</InvestorProfileContext.Provider>;
}

export function useInvestorProfile(): InvestorProfileContextValue {
  return useContext(InvestorProfileContext) ?? INERT;
}
