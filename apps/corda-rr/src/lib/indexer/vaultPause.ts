/* ─────────────────────────────────────────────────────────────
   INDEXER VAULT PAUSE STATE  (server-side, loader-only)

   Reads the decoded on-chain Vault accounts from the indexer's
   `/api/vaults` and returns the deposit/redemption pause flags for
   the configured vault. Emergency-stop halts both. Returns null when
   `INDEXER_URL` is unset or the indexer / vault is unreachable, so the
   UI degrades to "not paused" (same mock-friendly fallback as the
   other indexer readers). `INDEXER_URL` is server-only.
   ───────────────────────────────────────────────────────────── */
import { getConfiguredVaultId } from '@/lib/chain/program-ids';

const REQUEST_TIMEOUT_MS = 4000;

export interface VaultPauseState {
  depositsPaused: boolean;
  redemptionsPaused: boolean;
}

/** One row of the indexer `/api/vaults` response — the decoded on-chain
 *  `Vault`. The pause flags are u8s serialized as numbers (0 = clear). */
type IndexerVaultRow = {
  vaultId?: string;
  depositsPaused?: number;
  redemptionsPaused?: number;
  emergencyStop?: number;
};

function getIndexerUrl(): string | null {
  const raw = typeof process !== 'undefined' ? process.env?.INDEXER_URL : undefined;
  const trimmed = (raw ?? '').trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : null;
}

/**
 * The configured vault's deposit/redemption pause flags, read from the
 * indexer's decoded on-chain vault accounts (`/api/vaults`). Emergency-stop
 * is folded into both flags. Returns null (→ callers treat as not paused)
 * when the indexer is unconfigured/unreachable or the vault isn't found.
 */
export async function fetchVaultPauseState(): Promise<VaultPauseState | null> {
  const base = getIndexerUrl();
  if (!base) return null;

  let vaultId: bigint;
  try {
    vaultId = BigInt(getConfiguredVaultId());
  } catch {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/api/vaults`, { signal: controller.signal });
    if (!res.ok) return null;
    const rows = (await res.json()) as IndexerVaultRow[];
    const row = rows.find((r) => {
      try {
        return r.vaultId != null && BigInt(r.vaultId) === vaultId;
      } catch {
        return false;
      }
    });
    if (!row) return null;

    const emergency = (row.emergencyStop ?? 0) !== 0;
    return {
      depositsPaused: emergency || (row.depositsPaused ?? 0) !== 0,
      redemptionsPaused: emergency || (row.redemptionsPaused ?? 0) !== 0,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
