import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { EMPTY_SESSION, type SessionState } from '@/lib/session';

type SessionContextValue = {
  session: SessionState;
  isRefreshing: boolean;
  refresh: () => Promise<SessionState>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ initial, children }: { initial: SessionState; children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(initial);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refresh = useCallback(async (): Promise<SessionState> => {
    setIsRefreshing(true);
    try {
      const res = await fetch('/api/session', { cache: 'no-store' });
      const next = (await res.json()) as SessionState;
      setSession(next);
      return next;
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const value = useMemo(() => ({ session, isRefreshing, refresh }), [session, isRefreshing, refresh]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    // Sensible default for Storybook stories that render gate components
    // without wrapping them in a real provider.
    return {
      session: EMPTY_SESSION,
      isRefreshing: false,
      refresh: async () => EMPTY_SESSION,
    };
  }
  return ctx;
}
