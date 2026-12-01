/* ══════════════════════════════════════════════════════════════
   VAULT PROVIDER
   ------------------------------------------------------------
   Single source of vault data for the component tree. The route
   loader fetches live on-chain state (vToken price, min deposit,
   fees, pause status) overlaid on the mock VaultInfo and passes
   it here; components read it via `useVault()`.

   The context default is the mock `VAULT`, so components rendered
   WITHOUT a provider (Storybook, unit tests, routes that don't
   load chain state) keep working unchanged — exactly the seam
   HANDOFF.md prescribes ("a hook returning the same shape").
   ══════════════════════════════════════════════════════════════ */

import { createContext, useContext, type ReactNode } from 'react';
import type { VaultInfo } from '@/lib/types';
import { VAULT } from '@/lib/mock-data';

const VaultContext = createContext<VaultInfo>(VAULT);

export function VaultProvider({ vault, children }: { vault: VaultInfo; children: ReactNode }) {
  return <VaultContext.Provider value={vault}>{children}</VaultContext.Provider>;
}

/** Returns the active VaultInfo (chain-overlaid when a provider is present, mock otherwise). */
export function useVault(): VaultInfo {
  return useContext(VaultContext);
}
