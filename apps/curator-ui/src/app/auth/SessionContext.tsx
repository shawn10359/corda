import { createContext, useContext } from 'react';

import type { Capability, CuratorSession } from './session';

/**
 * The signed-in operator, for anything below the gate that needs to know what
 * the operator may do — the module nav, action buttons, and so on.
 *
 * Only ever populated with an authenticated session: [`AuthGate`] renders the
 * sign-in screen instead of its children otherwise, so consumers never have to
 * handle a signed-out case.
 */
const SessionContext = createContext<CuratorSession | null>(null);

export const SessionProvider = SessionContext.Provider;

export function useSession(): CuratorSession {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error('useSession must be used inside AuthGate');
  }
  return session;
}

/** Whether the signed-in operator holds `capability`. */
export function useCapability(capability: Capability): boolean {
  return useSession().capabilities.includes(capability);
}
