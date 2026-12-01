import type { PrivyClientConfig } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';

export const privyConfig = {
  loginMethods: ['wallet', 'email'],
  appearance: {
    theme: 'dark',
    accentColor: '#ff5637',
    landingHeader: 'Access Corda Curator',
    loginMessage: 'Connect the Solana wallet used for curator approvals.',
    showWalletLoginFirst: true,
    walletChainType: 'solana-only',
    walletList: ['phantom', 'detected_solana_wallets', 'wallet_connect_qr_solana'],
  },
  embeddedWallets: {
    ethereum: {
      createOnLogin: 'off',
    },
    solana: {
      createOnLogin: 'off',
    },
    showWalletUIs: false,
  },
  externalWallets: {
    solana: {
      connectors: toSolanaWalletConnectors({
        shouldAutoConnect: true,
      }),
    },
  },
} satisfies PrivyClientConfig;
