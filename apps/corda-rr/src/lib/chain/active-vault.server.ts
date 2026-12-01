import { investorBackendEndpoint, isInvestorBackendUrlMissing } from '@/lib/investor-backend';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { getConfiguredVaultId, getVaultProgramId } from '@/lib/chain/program-ids';
import { type VaultChainState } from '@/lib/chain/vault-reads';
import { apiError } from '~/lib/api-error.server';

/** `u64` fields arrive as decimal strings. */
export interface InvestorBackendVaultResponse {
  vtokenMint: string;
  vtokenSupply: string;
  vtokenDecimals: number;
  vtokenPrice: string;
  vtokenPriceDecimals: number;
}

export async function fetchActiveVaultFromInvestorBackend(timeoutMs = 5000): Promise<InvestorBackendVaultResponse | null> {
  const vaultId = getConfiguredVaultId();

  let endpoint: string;
  try {
    endpoint = investorBackendEndpoint(`/v1/vault/${vaultId}`);
  } catch (err) {
    if (isInvestorBackendUrlMissing(err)) return null;
    throw err;
  }

  try {
    const res = await fetch(endpoint, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as InvestorBackendVaultResponse;
  } catch {
    return null;
  }
}

export async function proxyActiveVaultFromInvestorBackend(timeoutMs = 8000): Promise<Response | null> {
  const vaultId = getConfiguredVaultId();

  let endpoint: string;
  try {
    endpoint = investorBackendEndpoint(`/v1/vault/${vaultId}`);
  } catch (err) {
    if (isInvestorBackendUrlMissing(err)) return null;
    throw err;
  }

  try {
    const res = await fetch(endpoint, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Safe because investor-backend's own error bodies are generic.
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof Error) {
      return apiError('bff_unreachable', 502, `GET /v1/vault/${vaultId}`, err);
    }
    throw err;
  }
}

export function legacyActiveVaultAccounts(chain: VaultChainState) {
  return {
    programId: getVaultProgramId().toBase58(),
    vault: deriveVaultPda().toBase58(),
    stablecoinMint: chain.stablecoinMint,
    vtokenMint: chain.vtokenMint,
    stablecoinVault: chain.stablecoinVault,
    vtokenVault: chain.vtokenVault,
    complianceAuthority: chain.complianceAuthority,
    vtokenPrice: chain.vtokenPrice ?? 0,
    // Oracle bundle — the client appends these as remaining_accounts
    // on create_redemption_proposal (and any future ix that calls
    // resolve_price without supplying a deposit/redemption snapshot).
    oracleWrapperProgram: chain.oracleWrapperProgram,
    vtokenOracleWrapperConfig: chain.vtokenOracleWrapperConfig,
    vtokenPriceFeed: chain.vtokenPriceFeed,
    stablecoinOracleWrapperConfig: chain.stablecoinOracleWrapperConfig,
    stablecoinPriceFeed: chain.stablecoinPriceFeed,
  };
}
