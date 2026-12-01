/** Owns the "how to get a wallet" dialog so anywhere that offers it opens the same one. */

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

import { NoWalletModal } from '@/components/wallet/NoWalletDetected';

type NoWalletContextValue = {
  open: () => void;
};

const NoWalletContext = createContext<NoWalletContextValue | null>(null);

export function NoWalletProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo<NoWalletContextValue>(() => ({ open: () => setOpen(true) }), []);

  return (
    <NoWalletContext.Provider value={value}>
      {children}
      <NoWalletModal open={open} onOpenChange={setOpen} />
    </NoWalletContext.Provider>
  );
}

/** Null outside the provider, where the error-page navbar renders. */
export function useNoWallet(): NoWalletContextValue | null {
  return useContext(NoWalletContext);
}
