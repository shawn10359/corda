/**
 * Mock wallet provider that mirrors the public surface of
 * `@solana/wallet-adapter-react` so the production swap is a one-line
 * import change. Auto-reconnects the last selected wallet from
 * localStorage on mount.
 *
 * NOT included on purpose (yet): signMessage, signTransaction, signAllTransactions.
 * Add them only when a real adapter ships.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { connectWallet as mockConnectWallet, WALLETS } from '@/lib/mock-data';
import type { Wallet } from '@/lib/types';

const STORAGE_KEY = 'corda_wallet_last';

export type WalletName = string;

export type WalletContextValue = {
  /** Whether the wallet implementation has finished initialising. */
  ready: boolean;
  wallets: Wallet[];
  wallet: Wallet | null;
  publicKey: string | null;
  connected: boolean;
  connecting: boolean;
  disconnecting: boolean;
  /** Whitelisted for the vault: the email has passed KYC. Linking a wallet is
   *  pointless before that, so the header's connect button waits for it. */
  kycApproved: boolean;
  /** True when the last login was rejected by Privy's allowlist (the
   *  connecting account isn't permitted). Drives the gate's
   *  "access restricted" screen. Always false in the mock provider. */
  accessDenied: boolean;
  /** Clears `accessDenied` so the user can retry with another account. */
  clearAccessDenied: () => void;
  email: string | null;
  /** Opens the provider's email-change flow; only a pre-approved address is taken. */
  changeEmail: () => void;
  select: (name: WalletName | null) => void;
  connect: (name?: WalletName) => Promise<void>;
  /** Disconnects the wallet while preserving the authenticated identity. */
  disconnect: () => Promise<void>;
  /** Ends the authenticated identity session (and disconnects its wallet). */
  signOut: () => Promise<void>;
};

export const WalletContext = createContext<WalletContextValue | null>(null);

export function PendingWalletProvider({ children }: { children: ReactNode }) {
  const value = useMemo<WalletContextValue>(
    () => ({
      ready: false,
      wallets: WALLETS,
      wallet: null,
      publicKey: null,
      connected: false,
      connecting: false,
      disconnecting: false,
      kycApproved: false,
      accessDenied: false,
      clearAccessDenied: () => {},
      email: null,
      changeEmail: () => {},
      select: () => {},
      connect: async () => {
        throw new Error('Wallet provider is not ready');
      },
      disconnect: async () => {},
      signOut: async () => {},
    }),
    []
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const autoReconnectAttempted = useRef(false);

  const select = useCallback((name: WalletName | null) => {
    if (name === null) {
      setWallet(null);
      return;
    }
    const found = WALLETS.find((w) => w.name === name) ?? null;
    setWallet(found);
  }, []);

  const connect = useCallback(
    async (name?: WalletName) => {
      const target = name ? (WALLETS.find((w) => w.name === name) ?? null) : (wallet ?? WALLETS[0] ?? null);
      if (!target) throw new Error('No wallet available');

      setConnecting(true);
      try {
        // TODO: Replace with real wallet adapter `wallet.connect()`.
        const info = await mockConnectWallet(target);
        setWallet(target);
        setPublicKey(info.address);
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(STORAGE_KEY, target.name);
        }
      } finally {
        setConnecting(false);
      }
    },
    [wallet]
  );

  const disconnect = useCallback(async () => {
    setDisconnecting(true);
    try {
      // TODO: Replace with real wallet adapter `wallet.disconnect()`.
      setPublicKey(null);
      setWallet(null);
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } finally {
      setDisconnecting(false);
    }
  }, []);
  useEffect(() => {
    if (autoReconnectAttempted.current) return;
    autoReconnectAttempted.current = true;
    if (typeof window === 'undefined') return;
    const last = window.localStorage.getItem(STORAGE_KEY);
    if (!last) return;
    connect(last).catch(() => {
      window.localStorage.removeItem(STORAGE_KEY);
    });
  }, [connect]);

  const value = useMemo<WalletContextValue>(
    () => ({
      ready: true,
      wallets: WALLETS,
      wallet,
      publicKey,
      connected: !!publicKey,
      connecting,
      disconnecting,
      // No Privy, no KYC to wait for.
      kycApproved: true,
      // The mock has no allowlist — never denies.
      accessDenied: false,
      clearAccessDenied: () => {},
      email: null,
      changeEmail: () => {},
      select,
      connect,
      disconnect,
      signOut: disconnect,
    }),
    [wallet, publicKey, connecting, disconnecting, select, connect, disconnect]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used inside <WalletProvider>');
  }
  return ctx;
}

/**
 * Non-throwing variant for components that may render OUTSIDE a
 * provider (e.g. the Navbar inside the root ErrorBoundary). Returns
 * null when there is no provider above.
 */
export function useOptionalWallet(): WalletContextValue | null {
  return useContext(WalletContext);
}
