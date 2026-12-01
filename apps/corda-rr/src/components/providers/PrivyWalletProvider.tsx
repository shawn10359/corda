/**
 * Privy-backed wallet provider. Feeds the SAME `WalletContext` as the
 * mock `WalletProvider`, so every `useWallet()` consumer is unchanged
 * — only the implementation behind the frozen contract swaps (the
 * same seam used by `useVault`).
 *
 * Graceful fallbacks, consistent with the rest of the integration:
 *   - No Privy app id         → render the mock provider (dev/demo without
 *     Privy still works). Deployed SSR passes the runtime value from
 *     investor-backend `/v1/config` through the root loader.
 *   - SSR / pre-hydration       → render the mock provider so
 *     `useWallet()` always has a context and hydration is stable;
 *     Privy (client-only) takes over after mount.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PrivyProvider, useConnectWallet, useLinkAccount, useLogin, usePrivy, useUpdateAccount, useUser, type User } from '@privy-io/react-auth';

/**
 * Whether a Privy login error means the account isn't on the app's allowlist.
 *
 * Privy surfaces this as `PrivyErrorCode.ALLOWLIST_REJECTED`
 * (`"allowlist_rejected"`), but that enum is type-only in the package's
 * runtime ESM, and the exact code string can shift across SDK versions — so we
 * match defensively on the substring rather than an exact constant. The
 * caller logs anything this doesn't catch, so a renamed code surfaces loudly
 * instead of silently skipping the "access restricted" screen.
 */
function isAllowlistRejection(error: unknown): boolean {
  return String(error ?? '')
    .toLowerCase()
    .includes('allowlist');
}
import { useWallets as useSolanaWallets, useSignTransaction, toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { setActiveSigner } from '@/lib/chain/wallet-bridge';
import { identifyInvestor, isInternalEmail, resetAnalytics, track } from '@/lib/analytics';
import { clearSessionCookie } from '@/lib/session-sync';
import { InvestorProfileProvider, useInvestorProfile } from '@/components/providers/InvestorProfileProvider';
import { WALLETS } from '@/lib/mock-data';
import type { Wallet } from '@/lib/types';
import { WalletContext, PendingWalletProvider, WalletProvider, type WalletContextValue, type WalletName } from '@/components/providers/WalletProvider';
import { MockAgreementsProvider, PrivyAgreementsBridge } from '@/components/providers/AgreementsProvider';
import {
  externalSolanaWalletConnectOptions,
  isLoginModalDismissal,
  isPrivyEmbeddedSolanaWallet,
  linkedSolanaWalletAddresses,
  selectActiveSolanaWallet,
  solanaWalletConnectionAction,
} from '@/components/providers/privyWalletSelection';
import { SessionCookieSync } from '@/components/providers/SessionCookieSync';

/**
 * Set when the user presses "Disconnect wallet". A dapp cannot revoke the
 * extension's trusted-site permission, so Privy / the extension can silently
 * reconnect the wallet (immediately or on the next page load). While this flag
 * is set the app treats the wallet as disconnected until the user explicitly
 * connects again.
 */
const WALLET_DISCONNECTED_KEY = 'corda_wallet_disconnected';

/// R3 staff and QA sign in with an R3 or Corda email (directly or through Google).
function isInternalUser(user: User | null | undefined): boolean {
  return isInternalEmail(user?.email?.address) || isInternalEmail(user?.google?.email);
}

function readWalletDisconnected(): boolean {
  try {
    return window.localStorage.getItem(WALLET_DISCONNECTED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeWalletDisconnected(value: boolean) {
  try {
    if (value) window.localStorage.setItem(WALLET_DISCONNECTED_KEY, '1');
    else window.localStorage.removeItem(WALLET_DISCONNECTED_KEY);
  } catch {
    /* storage unavailable — the in-memory flag still applies */
  }
}

/**
 * Bridges Privy's hooks onto the `WalletContextValue` contract. The
 * mock `wallets` list is still exposed for Storybook/dev surfaces;
 * production connection is delegated to Privy's external wallet modal.
 */
function PrivyWalletBridge({ children, vaultAddress }: { children: ReactNode; vaultAddress?: string }) {
  const { ready: privyReady, authenticated, getAccessToken, logout } = usePrivy();
  const { user, refreshUser } = useUser();

  // A returning investor's session restores without a login, so identify from the session too.
  const internalUser = isInternalUser(user);
  useEffect(() => {
    if (!privyReady) return;
    if (authenticated && user?.id) identifyInvestor(user.id, internalUser);
    else if (!authenticated) resetAnalytics();
  }, [privyReady, authenticated, user?.id, internalUser]);
  const { ready: solanaWalletsReady, wallets } = useSolanaWallets();
  const { signTransaction } = useSignTransaction();

  const [selected, setSelected] = useState<Wallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [walletDisconnected, setWalletDisconnected] = useState(readWalletDisconnected);
  const pending = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);

  const clearAccessDenied = useCallback(() => setAccessDenied(false), []);

  const settle = useCallback((err?: unknown) => {
    setConnecting(false);
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    if (err) p.reject(err);
    else p.resolve();
  }, []);

  const { login } = useLogin({
    onComplete: ({ user: loggedIn, isNewUser, wasAlreadyAuthenticated }) => {
      if (!wasAlreadyAuthenticated) {
        identifyInvestor(loggedIn.id, isInternalUser(loggedIn));
        track(isNewUser ? 'investor_signed_up' : 'investor_signed_in');
      }
      setAccessDenied(false);
      settle();
    },
    onError: (error) => {
      if (isAllowlistRejection(error)) {
        // Not on the app's Privy allowlist — surface it so the gate shows an
        // "access restricted" screen instead of a raw error.
        setAccessDenied(true);
      } else if (error && !isLoginModalDismissal(error)) {
        // Anything we don't explicitly handle: log it so a renamed/new
        // rejection code can't fail silently (otherwise the user just sees
        // the wallet modal close with no explanation).
        console.warn('[privy] unhandled login error:', error);
      }
      settle(error ?? new Error('Privy login failed'));
    },
  });
  const linkedAddresses = useMemo(() => linkedSolanaWalletAddresses(user?.linkedAccounts), [user?.linkedAccounts]);
  const { connectWallet: connectExternalWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => {
      if (linkedAddresses.size > 0 && !linkedAddresses.has(wallet.address)) {
        settle(
          new Error('That wallet is not linked to this account. Reconnect the wallet originally used with this email, or sign in with a different email.')
        );
        return;
      }
      setAccessDenied(false);
      settle();
    },
    onError: (error) => {
      settle(error ?? new Error('Privy wallet connection failed'));
    },
  });
  const { linkWallet } = useLinkAccount({
    onSuccess: ({ linkMethod }) => {
      track('wallet_linked', { link_method: linkMethod });
      setAccessDenied(false);
      // Pull linkedAccounts back in immediately so the just-linked wallet is
      // recognized as this DID's active wallet (selectActiveSolanaWallet needs
      // it in linkedAddresses) without waiting for a background refresh.
      void refreshUser()
        .catch((error) => {
          console.warn('[privy] failed to refresh the newly linked wallet:', error);
        })
        .finally(() => settle());
    },
    onError: (error) => {
      settle(error ?? new Error('Privy wallet link failed'));
    },
  });

  // The DID, not the email, is the KYC/whitelist key, so a change needs nothing
  // on our side.
  const { updateEmail } = useUpdateAccount({
    onSuccess: () => {
      void refreshUser().catch((error) => {
        console.warn('[privy] failed to refresh the updated email:', error);
      });
    },
    onError: (error) => {
      console.warn('[privy] email update failed:', error);
    },
  });

  // The active wallet must belong to the CURRENT DID, not just be connected in
  // the extension — otherwise a wallet a previous user connected lingers in
  // useSolanaWallets() and shows as this user's wallet across a re-login.
  const activeWallet = selectActiveSolanaWallet(wallets, linkedAddresses);
  const publicKey = activeWallet?.address ?? null;
  // An authenticated session is not ready for gate decisions until its user
  // object has loaded. Otherwise linkedAccounts briefly look empty during
  // session restoration.
  const ready = privyReady && solanaWalletsReady && (!authenticated || user !== null);
  const connected = ready && authenticated && publicKey !== null && !walletDisconnected;

  // On login-as-a-different-user (or logout), drop local wallet state and
  // physically disconnect any extension wallet NOT linked to the new DID, so a
  // prior user's Phantom can't linger connected. Guarded to skip first mount
  // and to never disconnect a wallet the current user just linked.
  const userId = user?.id ?? null;
  const prevUserId = useRef<string | null>(null);
  useEffect(() => {
    if (prevUserId.current !== null && prevUserId.current !== userId) {
      setSelected(null);
      setActiveSigner(null);
      for (const w of wallets) {
        if (!isPrivyEmbeddedSolanaWallet(w) && !linkedAddresses.has(w.address)) {
          void w.disconnect().catch(() => {});
        }
      }
    }
    prevUserId.current = userId;
  }, [userId, wallets, linkedAddresses]);

  // Register the signer for the (non-React) write path; clear it
  // whenever we're not connected so a stale signer can't be used.
  useEffect(() => {
    if (!connected || !activeWallet || !publicKey) {
      setActiveSigner(null);
      return;
    }
    setActiveSigner({
      publicKey,
      getAccessToken,
      signTransaction: async (serializedTx) => {
        const { signedTransaction } = await signTransaction({
          transaction: serializedTx,
          wallet: activeWallet,
        });
        return signedTransaction;
      },
    });
    return () => setActiveSigner(null);
  }, [connected, activeWallet, publicKey, signTransaction]);

  const select = useCallback((name: WalletName | null) => {
    setSelected(name ? (WALLETS.find((w) => w.name === name) ?? null) : null);
  }, []);

  const connect = useCallback(
    (name?: WalletName) => {
      if (name) select(name);
      if (!ready) {
        return Promise.reject(new Error('Wallet provider is not ready'));
      }
      // An explicit connect ends a user-requested disconnect. If the extension
      // is still connected (trusted site), this alone reconnects the wallet.
      setWalletDisconnected(false);
      writeWalletDisconnected(false);
      const action = solanaWalletConnectionAction(authenticated, activeWallet !== null, linkedAddresses.size);
      if (action === 'already-connected') return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        pending.current = { resolve, reject };
        setConnecting(true);
        try {
          if (action === 'link') {
            // Authenticated (via email) → LINK an external Solana wallet (SIWS
            // ownership signature). Linking writes it into the DID's
            // linkedAccounts AND connects it into useWallets(), so the curator
            // Privy webhook (which reads linked_accounts) whitelists it. A plain
            // connectWallet only connects for the session and never links, so it
            // would never get whitelisted.
            linkWallet(externalSolanaWalletConnectOptions(name));
          } else if (action === 'reconnect') {
            // The DID already owns a linked wallet. Reconnect it for this
            // browser session; calling linkWallet again produces Privy's
            // "associated with another account" conflict flow.
            connectExternalWallet(externalSolanaWalletConnectOptions(name));
          } else {
            // Unauthenticated → email-only login (establishes the Privy DID
            // with no wallet; the wallet is connected after KYC).
            login({ loginMethods: ['email'] });
          }
        } catch (error) {
          settle(error);
        }
      });
    },
    [authenticated, activeWallet, linkedAddresses, ready, select, linkWallet, connectExternalWallet, login, settle]
  );

  const disconnectActiveWallet = useCallback(async () => {
    // Disconnect every external extension wallet, not only the active one, so
    // no connected wallet is left for selectActiveSolanaWallet to pick up.
    await Promise.all(
      wallets
        .filter((w) => !isPrivyEmbeddedSolanaWallet(w))
        .map((w) =>
          w.disconnect().catch(() => {
            /* wallet already gone / extension closed / no programmatic disconnect */
          })
        )
    );
    setActiveSigner(null);
    setSelected(null);
  }, [wallets]);

  const disconnect = useCallback(async () => {
    setDisconnecting(true);
    // Flip the app state first so the UI disconnects even if the extension
    // ignores or silently reverses the programmatic disconnect.
    setWalletDisconnected(true);
    writeWalletDisconnected(true);
    try {
      // Wallet disconnection and identity logout are intentionally separate.
      // Keeping the Privy session keeps the investor signed in and lets the
      // already-linked wallet use the reconnect path above.
      await disconnectActiveWallet();
    } finally {
      setDisconnecting(false);
    }
  }, [disconnectActiveWallet]);

  const signOut = useCallback(async () => {
    setDisconnecting(true);
    try {
      await disconnectActiveWallet();
      try {
        await logout();
      } catch {
        /* no active Privy session */
      }
      // Cleared here as well as by SessionCookieSync: a sign-out that leaves the page straight
      // away would otherwise cancel that request.
      await clearSessionCookie();
    } finally {
      setDisconnecting(false);
    }
  }, [disconnectActiveWallet, logout]);

  // If auth completes outside our connect() promise (e.g. session
  // restore), make sure we don't leave `connecting` stuck on.
  useEffect(() => {
    if (connected && connecting) settle();
  }, [connected, connecting, settle]);

  const { profile } = useInvestorProfile();
  const kycApproved = !!vaultAddress && (profile?.whitelistedVaults ?? []).includes(vaultAddress);

  const value = useMemo<WalletContextValue>(
    () => ({
      ready,
      wallets: WALLETS,
      wallet: connected ? (selected ?? WALLETS[0]) : null,
      publicKey,
      connected,
      connecting,
      disconnecting,
      kycApproved,
      accessDenied,
      clearAccessDenied,
      email: user?.email?.address ?? null,
      changeEmail: updateEmail,
      select,
      connect,
      disconnect,
      signOut,
    }),
    [
      ready,
      connected,
      selected,
      publicKey,
      connecting,
      disconnecting,
      kycApproved,
      authenticated,
      accessDenied,
      clearAccessDenied,
      user?.email?.address,
      updateEmail,
      select,
      connect,
      disconnect,
      signOut,
    ]
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function PrivyWalletProvider({
  children,
  appId,
  investorBackendUrl,
  vaultAddress,
}: {
  children: ReactNode;
  appId?: string;
  investorBackendUrl?: string;
  vaultAddress?: string;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const resolvedAppId = (appId ?? '').trim();

  // No app id → mock provider keeps dev/demo without Privy working.
  if (!resolvedAppId) {
    return (
      <MockAgreementsProvider>
        <WalletProvider>{children}</WalletProvider>
      </MockAgreementsProvider>
    );
  }

  // Server/pre-hydration with a real Privy app id: expose a pending wallet
  // context so gates don't briefly render disconnected wallet UI before
  // Privy restores auth and external-wallet state on the client.
  if (!mounted) {
    return (
      <MockAgreementsProvider>
        <PendingWalletProvider>{children}</PendingWalletProvider>
      </MockAgreementsProvider>
    );
  }

  return (
    <PrivyProvider
      appId={resolvedAppId}
      config={{
        appearance: {
          walletChainType: 'solana-only',
          // Mirrors curator-ui, where this list is known to work.
          walletList: ['phantom', 'detected_solana_wallets', 'wallet_connect_qr_solana'],
        },
        // Email-only login: the first auth step establishes the Privy DID via
        // email (no wallet). The external wallet is linked AFTER KYC. Note this
        // is a UI filter — the hard email-only guarantee is the Privy Dashboard
        // (disable Wallet as a login method).
        loginMethods: ['email'],
        // Never create a Privy-managed/embedded wallet (createOnLogin: off):
        // users bring their own browser-extension wallet, so Privy is not acting
        // as custodian and we are not billed for managed wallets.
        embeddedWallets: {
          ethereum: { createOnLogin: 'off' },
          solana: { createOnLogin: 'off' },
          showWalletUIs: false,
        },
        externalWallets: {
          solana: { connectors: toSolanaWalletConnectors() },
        },
      }}
    >
      <SessionCookieSync />
      <InvestorProfileProvider backendUrl={investorBackendUrl}>
        <PrivyAgreementsBridge backendUrl={investorBackendUrl}>
          <PrivyWalletBridge vaultAddress={vaultAddress}>{children}</PrivyWalletBridge>
        </PrivyAgreementsBridge>
      </InvestorProfileProvider>
    </PrivyProvider>
  );
}
