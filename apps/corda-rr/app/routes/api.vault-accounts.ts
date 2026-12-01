import type { Route } from './+types/api.vault-accounts';
import { legacyActiveVaultAccounts, proxyActiveVaultFromInvestorBackend } from '@/lib/chain/active-vault.server';
import { fetchVaultChainState } from '@/lib/chain/vault-reads';

/**
 * Server-side resolver for the account pubkeys the client needs to
 * build a deposit/redemption proposal instruction.
 *
 * Two modes (in order of preference):
 *
 *   1. Investor-backend proxy — set `INVESTOR_BACKEND_URL`. Forwards to the investor-backend's
 *      `GET /v1/vault/{vault_id}`, which decodes the on-chain `Vault`
 *      via the same `vault_core::state::Vault` type the program uses.
 *      Removes the offset-table drift risk of the TS decoder below.
 *      Response is a superset of the legacy shape (adds fees, paused
 *      flags, vtokenPriceDecimals — existing callers ignore extras).
 *
 *   2. LEGACY TS DECODER — reads the Vault account over RPC and decodes
 *      via `vault-reads.ts`'s fixed-offset reader. Still wired so the
 *      route degrades gracefully when the investor-backend isn't running.
 *
 * 503 when neither produces a vault — the client cleanly falls back to
 * the mock submit path.
 */
export async function loader(_: Route.LoaderArgs) {
  const proxied = await proxyActiveVaultFromInvestorBackend();
  if (proxied) return proxied;

  // Intentional offline fallback: local/dev can still decode the vault over RPC.
  const chain = await fetchVaultChainState();
  if (!chain) {
    return Response.json({ error: 'vault_unavailable' }, { status: 503 });
  }
  return Response.json(legacyActiveVaultAccounts(chain));
}
