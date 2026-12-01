/**
 * Exposes Terms & Privacy acceptance as a small, mock-safe contract so the gate UI never
 * has to call Privy hooks directly.
 *
 * Before sign-in, acceptance is kept in `localStorage`, so the terms can be
 * accepted first. After sign-in it is kept in the investor records, written
 * through the investor-backend (the browser calls it directly with the user's
 * Privy access token) and read back from the investor profile, so it survives
 * across devices. An acceptance given before sign-in is copied to the record
 * once they sign in, and the browser copy is then tied to that user's DID.
 *
 * Two implementations behind one context, mirroring `PrivyWalletProvider`:
 *   - `PrivyAgreementsBridge` — real, must render inside `<PrivyProvider>`
 *     and `<InvestorProfileProvider>`.
 *   - `MockAgreementsProvider` — dev/demo without Privy; persists to
 *     `localStorage` so the gate still advances.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePrivy, useUser } from '@privy-io/react-auth';
import {
  acceptancePatch,
  hasAccepted as localHasAccepted,
  profileHasAccepted,
  type AgreementKey,
  type LocalAgreements as StoredAgreements,
} from '@/lib/agreements';
import { normalizeBaseUrl, publicInvestorBackendEndpoint } from '@/lib/investor-backend';
import { parseInvestorTerms } from '@/lib/investor-records';
import { useInvestorProfile } from '@/components/providers/InvestorProfileProvider';

export type AgreementsContextValue = {
  /** Whether the auth provider and the investor profile have finished loading. */
  ready: boolean;
  /** Whether there is a Privy user we can record acceptance for. */
  authenticated: boolean;
  /** Signed out: accepted in this browser. Signed in: on the investor record. */
  hasAccepted: (agreement: AgreementKey) => boolean;
  /** Records acceptance of `agreement`, persisting it durably. */
  accept: (agreement: AgreementKey) => Promise<void>;
  /** True while a pre-sign-in acceptance is copied to the investor record. */
  syncing: boolean;
};

const AgreementsContext = createContext<AgreementsContextValue | null>(null);

/* ── Browser copy ── */

const STORAGE_KEY = 'corda_agreements';

/** `did` is the Privy user the acceptance was recorded for; absent when it
 *  was given before sign-in. */
type LocalAgreements = StoredAgreements & { did?: string };

function readLocalAgreements(): LocalAgreements {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function writeLocalAgreements(next: LocalAgreements) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

/* ── Real bridge (inside <PrivyProvider>) ── */

export function PrivyAgreementsBridge({ children, backendUrl }: { children: ReactNode; backendUrl?: string }) {
  const { ready: privyReady, authenticated, getAccessToken } = usePrivy();
  const { user } = useUser();
  const { ready: profileReady, profile, apply, refresh } = useInvestorProfile();
  const resolvedBackendUrl = useMemo(() => normalizeBaseUrl(backendUrl), [backendUrl]);

  const userId = user?.id ?? null;
  const remoteAccepted = profileHasAccepted('terms', profile);
  const ready = privyReady && profileReady;

  const [local, setLocal] = useState<LocalAgreements>(readLocalAgreements);
  const saveLocal = useCallback((next: LocalAgreements) => {
    writeLocalAgreements(next);
    setLocal(next);
  }, []);

  const recordAcceptance = useCallback(
    async (agreement: AgreementKey) => {
      const token = await getAccessToken();
      if (!token) throw new Error('Cannot record agreement: no Privy session');

      const endpoint = publicInvestorBackendEndpoint('/v1/auth/accept-agreement', resolvedBackendUrl);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ agreement }),
      });
      if (!res.ok) {
        throw new Error(`Failed to record ${agreement} acceptance (${res.status})`);
      }

      const body = (await res.json().catch(() => null)) as {
        terms?: unknown;
      } | null;
      const terms = parseInvestorTerms(body?.terms);
      if (terms) apply({ terms });
      else await refresh();
    },
    [getAccessToken, resolvedBackendUrl, apply, refresh]
  );

  const accept = useCallback(
    async (agreement: AgreementKey) => {
      if (authenticated) await recordAcceptance(agreement);
      saveLocal({
        ...acceptancePatch(agreement, Math.floor(Date.now() / 1000)),
        ...(authenticated && userId ? { did: userId } : {}),
      });
    },
    [authenticated, recordAcceptance, saveLocal, userId]
  );

  // Copy an acceptance given before sign-in to the investor record. One
  // recorded for a different user is ignored, so they're asked themselves.
  const syncing = authenticated && !!userId && profileReady && !remoteAccepted && localHasAccepted('terms', local) && (!local.did || local.did === userId);
  const syncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!syncing || !userId || syncedFor.current === userId) return;
    syncedFor.current = userId;
    recordAcceptance('terms')
      .then(() => saveLocal({ ...local, did: userId }))
      // Drop the browser copy so the gate asks them directly instead.
      .catch(() => saveLocal({}));
  }, [local, recordAcceptance, saveLocal, syncing, userId]);

  const value = useMemo<AgreementsContextValue>(
    () => ({
      ready,
      authenticated,
      hasAccepted: (a) => (authenticated ? profileHasAccepted(a, profile) : localHasAccepted(a, local)),
      accept,
      syncing,
    }),
    [ready, authenticated, profile, local, accept, syncing]
  );

  return <AgreementsContext.Provider value={value}>{children}</AgreementsContext.Provider>;
}

/* ── Mock provider (no Privy) ── */

export function MockAgreementsProvider({ children }: { children: ReactNode }) {
  const [local, setLocal] = useState<LocalAgreements>(readLocalAgreements);

  const accept = useCallback(async (agreement: AgreementKey) => {
    const current = readLocalAgreements();
    const next: LocalAgreements = {
      ...current,
      ...acceptancePatch(agreement, Math.floor(Date.now() / 1000)),
    };
    if (typeof window !== 'undefined') writeLocalAgreements(next);
    setLocal(next);
  }, []);

  const value = useMemo<AgreementsContextValue>(
    () => ({
      ready: true,
      authenticated: true,
      hasAccepted: (a) => localHasAccepted(a, local),
      accept,
      syncing: false,
    }),
    [local, accept]
  );

  return <AgreementsContext.Provider value={value}>{children}</AgreementsContext.Provider>;
}

/**
 * Non-throwing accessor. Returns an inert value when rendered outside a
 * provider (e.g. Storybook) so gate components don't crash.
 */
export function useAgreements(): AgreementsContextValue {
  const ctx = useContext(AgreementsContext);
  if (!ctx) {
    return {
      ready: true,
      authenticated: false,
      hasAccepted: () => false,
      accept: async () => {},
      syncing: false,
    };
  }
  return ctx;
}
