import type { ConnectWalletModalOptions, LinkedAccountWithMetadata } from '@privy-io/react-auth';
import type { ConnectedStandardSolanaWallet } from '@privy-io/react-auth/solana';
import type { WalletName } from '@/components/providers/WalletProvider';

type StandardWalletMetadata = {
  name?: string;
  isPrivyWallet?: boolean;
};

function getStandardWalletMetadata(wallet: ConnectedStandardSolanaWallet): StandardWalletMetadata | null {
  return (wallet.standardWallet ?? null) as StandardWalletMetadata | null;
}

/** Privy reports the user closing its login modal as this error code. */
export function isLoginModalDismissal(error: unknown): boolean {
  return error === 'exited_auth_flow';
}

export function isPrivyEmbeddedSolanaWallet(wallet: ConnectedStandardSolanaWallet): boolean {
  const standardWallet = getStandardWalletMetadata(wallet);
  return standardWallet?.isPrivyWallet === true || standardWallet?.name?.toLowerCase() === 'privy';
}

/** Solana wallet addresses linked to the authenticated Privy user (its DID).
 *  The active wallet must be one of these, so a browser-extension wallet a
 *  *previous* user connected (which lingers in useWallets across a Privy
 *  login) can't be mistaken for the current user's wallet. Addresses are exact
 *  base58 — case-sensitive; never lowercase/normalize (that would never match). */
export function linkedSolanaWalletAddresses(linkedAccounts: LinkedAccountWithMetadata[] | undefined): Set<string> {
  const addresses = new Set<string>();
  for (const account of linkedAccounts ?? []) {
    if (account.type === 'wallet' && account.chainType === 'solana') {
      addresses.add(account.address);
    }
  }
  return addresses;
}

/** The connected external Solana wallet that ALSO belongs to the current DID.
 *  Intersecting connected-extension-wallets with the DID's linked accounts is
 *  what scopes the wallet to the authenticated identity. */
export function selectActiveSolanaWallet(wallets: ConnectedStandardSolanaWallet[], linkedAddresses: ReadonlySet<string>): ConnectedStandardSolanaWallet | null {
  return wallets.find((wallet) => !isPrivyEmbeddedSolanaWallet(wallet) && linkedAddresses.has(wallet.address)) ?? null;
}

export function externalSolanaWalletConnectOptions(walletName?: WalletName | null): ConnectWalletModalOptions {
  const base = { walletChainType: 'solana-only' } as const;

  if (walletName === 'Phantom') {
    return { ...base, walletList: ['phantom'] };
  }

  // Must match the provider-wide list. Narrowing it to detected wallets leaves
  // Privy at "No wallets found" in a browser with no extension, and takes the
  // WalletConnect QR away with it.
  return {
    ...base,
    walletList: ['phantom', 'detected_solana_wallets', 'wallet_connect_qr_solana'],
  };
}

export type SolanaWalletConnectionAction = 'login' | 'already-connected' | 'reconnect' | 'link';

/**
 * Linking is a one-time identity operation. Once the current Privy user has a
 * Solana wallet in linkedAccounts, subsequent sessions must reconnect that
 * wallet instead of trying to link it again.
 */
export function solanaWalletConnectionAction(authenticated: boolean, hasActiveWallet: boolean, linkedWalletCount: number): SolanaWalletConnectionAction {
  if (!authenticated) return 'login';
  if (hasActiveWallet) return 'already-connected';
  return linkedWalletCount > 0 ? 'reconnect' : 'link';
}
