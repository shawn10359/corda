import { describe, expect, it } from 'vitest';
import type { ConnectedStandardSolanaWallet } from '@privy-io/react-auth/solana';
import {
  externalSolanaWalletConnectOptions,
  isLoginModalDismissal,
  isPrivyEmbeddedSolanaWallet,
  linkedSolanaWalletAddresses,
  selectActiveSolanaWallet,
  solanaWalletConnectionAction,
} from '@/components/providers/privyWalletSelection';

function connectedWallet(address: string, standardWallet: { name?: string; isPrivyWallet?: boolean }): ConnectedStandardSolanaWallet {
  return { address, standardWallet } as unknown as ConnectedStandardSolanaWallet;
}

describe('isLoginModalDismissal', () => {
  it("matches only Privy's user-closed code", () => {
    expect(isLoginModalDismissal('exited_auth_flow')).toBe(true);
    expect(isLoginModalDismissal('exited_link_flow')).toBe(false);
    expect(isLoginModalDismissal(new Error('exited_auth_flow'))).toBe(false);
    expect(isLoginModalDismissal(undefined)).toBe(false);
  });
});

describe('privy wallet selection', () => {
  it("detects Privy's embedded Solana wallet", () => {
    expect(
      isPrivyEmbeddedSolanaWallet(
        connectedWallet('CrdMdcqRAAAAAAAAAb965', {
          name: 'Privy',
          isPrivyWallet: true,
        })
      )
    ).toBe(true);
  });

  it("prefers an external Solana wallet over Privy's embedded wallet", () => {
    const embedded = connectedWallet('CrdMdcqRAAAAAAAAAb965', {
      name: 'Privy',
      isPrivyWallet: true,
    });
    const phantom = connectedWallet('Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e', {
      name: 'Phantom',
    });

    expect(selectActiveSolanaWallet([embedded, phantom], new Set([phantom.address]))).toBe(phantom);
  });

  it('ignores a connected wallet not linked to the current user (cross-login bleed)', () => {
    const phantom = connectedWallet('Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e', {
      name: 'Phantom',
    });
    // Connected in the extension, but not among THIS user's linked wallets.
    expect(selectActiveSolanaWallet([phantom], new Set())).toBeNull();
  });

  it('does not select an embedded wallet when no external wallet is connected', () => {
    const embedded = connectedWallet('CrdMdcqRAAAAAAAAAb965', {
      name: 'Privy',
      isPrivyWallet: true,
    });

    expect(selectActiveSolanaWallet([embedded], new Set())).toBeNull();
  });

  it('collects only solana wallet linked-account addresses, exact base58', () => {
    const linked = [
      { type: 'wallet', chainType: 'solana', address: 'Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e' },
      { type: 'wallet', chainType: 'ethereum', address: '0xabc' },
      { type: 'email', address: 'a@b.com' },
    ] as unknown as Parameters<typeof linkedSolanaWalletAddresses>[0];
    const addrs = linkedSolanaWalletAddresses(linked);
    expect(addrs.has('Gn6EMRPQqYsVvmMwCSRkRfyChN6eC5MWFAUuXgXPfx3e')).toBe(true);
    expect(addrs.has('0xabc')).toBe(false);
    expect(addrs.has('gn6emrpqqysvvmmwcsrkrfychn6ec5mwfauuxgxpfx3e')).toBe(false);
    expect(addrs.size).toBe(1);
  });

  it("opens Privy's external wallet modal in Solana-only mode", () => {
    expect(externalSolanaWalletConnectOptions('Phantom')).toEqual({
      walletChainType: 'solana-only',
      walletList: ['phantom'],
    });
  });

  /* A narrower list here overrides the provider's and strands anyone with no
     extension at "No wallet found", WalletConnect included. */
  it('offers WalletConnect when no particular wallet is being reconnected', () => {
    expect(externalSolanaWalletConnectOptions()?.walletList).toContain('wallet_connect_qr_solana');
    expect(externalSolanaWalletConnectOptions('Solflare')?.walletList).toContain('wallet_connect_qr_solana');
  });

  it('reconnects an existing linked wallet instead of linking it again', () => {
    expect(solanaWalletConnectionAction(true, false, 1)).toBe('reconnect');
  });

  it('only links a wallet for an authenticated user with no linked wallet', () => {
    expect(solanaWalletConnectionAction(true, false, 0)).toBe('link');
    expect(solanaWalletConnectionAction(false, false, 0)).toBe('login');
    expect(solanaWalletConnectionAction(true, true, 1)).toBe('already-connected');
  });
});
