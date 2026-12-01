// The vault's two tokens as the UI labels them: their mints' Metaplex symbols,
// with the original hardcoded labels as the fallback for a mint without metadata.
import type { CuratorVaultConfigState } from './types';

export interface TokenLabels {
  vtoken: string;
  stablecoin: string;
}

export const FALLBACK_TOKEN_LABELS: TokenLabels = { vtoken: 'EPIC', stablecoin: 'USDC' };

export function tokenLabels(config?: CuratorVaultConfigState): TokenLabels {
  return {
    vtoken: config?.vtokenLabel || FALLBACK_TOKEN_LABELS.vtoken,
    stablecoin: config?.stablecoinLabel || FALLBACK_TOKEN_LABELS.stablecoin,
  };
}
