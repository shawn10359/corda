import type { ConnectWalletModalOptions, LinkedAccountWithMetadata } from '@privy-io/react-auth';
import type { ConnectedStandardSolanaWallet } from '@privy-io/react-auth/solana';

type StandardWalletMetadata = {
  name?: string;
  isPrivyWallet?: boolean;
};

function getStandardWalletMetadata(wallet: ConnectedStandardSolanaWallet): StandardWalletMetadata | null {
  return (wallet.standardWallet ?? null) as StandardWalletMetadata | null;
}

export function isPrivyEmbeddedSolanaWallet(wallet: ConnectedStandardSolanaWallet) {
  const standardWallet = getStandardWalletMetadata(wallet);
  return standardWallet?.isPrivyWallet === true || standardWallet?.name?.toLowerCase() === 'privy';
}

export function linkedSolanaWalletAddresses(linkedAccounts: LinkedAccountWithMetadata[] | undefined): Set<string> {
  const addresses = new Set<string>();

  for (const account of linkedAccounts ?? []) {
    if (account.type === 'wallet' && account.chainType === 'solana') {
      addresses.add(account.address);
    }
  }

  return addresses;
}

export function selectActiveSolanaWallet(wallets: ConnectedStandardSolanaWallet[], linkedAddresses: ReadonlySet<string>): ConnectedStandardSolanaWallet | null {
  return wallets.find((wallet) => !isPrivyEmbeddedSolanaWallet(wallet) && linkedAddresses.has(wallet.address)) ?? null;
}

export function externalSolanaWalletConnectOptions(): ConnectWalletModalOptions {
  return {
    walletChainType: 'solana-only',
    // Keep the explicit reconnect/link flow aligned with the provider-wide
    // config. The in-app browser may not have an injected wallet, so limiting
    // this list to detected wallets leaves Privy at “No wallets found” and
    // hides the WalletConnect QR fallback.
    walletList: ['phantom', 'detected_solana_wallets', 'wallet_connect_qr_solana'],
    description: 'Connect the Solana wallet used for curator approvals.',
  };
}

export type SolanaWalletConnectionAction = 'login' | 'already-connected' | 'reconnect' | 'link';

export function solanaWalletConnectionAction(authenticated: boolean, hasActiveWallet: boolean, linkedWalletCount: number): SolanaWalletConnectionAction {
  if (!authenticated) return 'login';
  if (hasActiveWallet) return 'already-connected';
  return linkedWalletCount > 0 ? 'reconnect' : 'link';
}
