/* ══════════════════════════════════════════════════════════════
   INDEXER ACTIVITY READS  (server-side, loader-only)
   ------------------------------------------------------------
   Talks to the corda-protocol-mvp indexer service (Kotlin/Ktor),
   branch `indexer-events-processing` and later. `INDEXER_URL` is
   server-only (unprefixed env) so the endpoint stays out of the
   client bundle — reads happen in route loaders, consistent with
   the hybrid architecture.

   The new indexer publishes domain-specific lifecycle endpoints
   instead of the old raw-activity feed. We combine deposits +
   redemptions into the UI's `Transaction` / `PortfolioTransaction`
   shapes. Atomic `*_raw` units divided by 1e6.

   Every function returns null on any failure (unset URL, 503,
   bad payload) so callers fall back to mocks without a try/catch
   at the call site.

   KNOWN GAPS (awaiting protocol-team changes — tracked in
   INTEGRATION_PLAN.md):
     • `/api/deposits` and `/api/redemptions` have no `investor`
       filter; per-investor history fetches a capped page and
       filters client-side. Misses older history once volume
       exceeds the cap. Confirmed with the protocol team to be a
       follow-up.
   ══════════════════════════════════════════════════════════════ */

import type { Transaction, PortfolioTransaction } from '@/lib/types';

const ATOMIC = 1_000_000;
const REQUEST_TIMEOUT_MS = 4000;
/** Cap when filtering deposits/redemptions client-side until the
 *  indexer adds an `?investor=` param. */
const INVESTOR_FILTER_FETCH_CAP = 200;

/** New-indexer DTOs — snake_case JSON to match the Kotlin
 *  @SerialName wire format. Long values arrive as JS numbers
 *  (atomic units fit comfortably within Number.MAX_SAFE_INTEGER
 *  for any realistic vault volume). */
interface PaginatedResponse<T> {
  total: number;
  limit: number;
  offset: number;
  items: T[];
}

interface DepositDto {
  id: string;
  investor: string;
  // Unsigned u64 decimal string to prevent overflow of singed long
  proposal_id: string;
  batch_snapshot_id: number | null;
  usdc_amount_raw: number;
  settled_vtokens_minted_raw: number | null;
  investment_settled_fee_profit_raw: number | null;
  created_activity_id: string | null;
  settled_activity_id: string | null;
  created_signature: string | null;
  settled_signature: string | null;
  on_chain_deposit_timestamp: string | null;
  on_chain_settlement_timestamp: string | null;
  indexer_deposit_timestamp: string | null;
  indexer_settlement_timestamp: string | null;
  indexer_updated_at: string | null;
  settled: boolean;
  /** Absent on indexers older than PROT-4219. */
  rejected?: boolean;
}

interface RedemptionDto {
  id: string;
  investor: string;
  // Unsigned u64 decimal string to prevent overflow of singed long
  proposal_id: string;
  batch_snapshot_id: number | null;
  vtoken_amount_raw: number;
  usdc_expected_raw: number;
  /** Actually burned at settlement. Null while pending. */
  settled_vtokens_burned_raw: number | null;
  /** Actually paid to the investor at settlement. Differs from
   *  `usdc_expected_raw` when price drifted between proposal and
   *  batch settle, and after deducting the exit fee. */
  settled_usdc_paid_raw: number | null;
  /** Per-vToken price at settle time, raw units (6 decimals). */
  settled_vtoken_price_raw: number | null;
  redemption_settled_exit_fee_raw: number | null;
  created_activity_id: string | null;
  settled_activity_id: string | null;
  created_signature: string | null;
  settled_signature: string | null;
  on_chain_created_timestamp: string | null;
  on_chain_settled_timestamp: string | null;
  indexer_created_timestamp: string | null;
  indexer_settled_timestamp: string | null;
  indexer_updated_at: string | null;
  settled: boolean;
}

function getIndexerUrl(): string | null {
  const raw = typeof process !== 'undefined' ? process.env?.INDEXER_URL : undefined;
  const trimmed = (raw ?? '').trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : null;
}

async function getJson<T>(path: string): Promise<T | null> {
  const base = getIndexerUrl();
  if (!base) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${path}`, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A deposit row always describes the investor's own deposit transaction.
// Settlement (and the off-ramp / mint steps behind it) are internal curator
// work, so their dates and signatures must never replace the deposit's.
function depositTimestamp(d: DepositDto): string {
  return d.on_chain_deposit_timestamp ?? d.indexer_deposit_timestamp ?? '';
}

// When vTokens were minted (InvestmentSettled); undefined while pending.
function depositSettledTimestamp(d: DepositDto): string | undefined {
  if (!d.settled) return undefined;
  return d.on_chain_settlement_timestamp ?? d.indexer_settlement_timestamp ?? undefined;
}

// A redemption row is dated by, and identified by, the request the investor
// signed. Settlement is a separate transaction with its own date and
// signature (`redemptionSettledTimestamp` / `redemptionSettledTxRef`), so it
// must not replace the request's once the redemption completes.
function redemptionTimestamp(r: RedemptionDto): string {
  return r.on_chain_created_timestamp ?? r.indexer_created_timestamp ?? '';
}

// When the USDC was paid out; undefined while pending.
function redemptionSettledTimestamp(r: RedemptionDto): string | undefined {
  if (!r.settled) return undefined;
  return r.on_chain_settled_timestamp ?? r.indexer_settled_timestamp ?? undefined;
}

function depositTxRef(d: DepositDto): string {
  return d.created_signature ?? '';
}

function redemptionTxRef(r: RedemptionDto): string {
  return r.created_signature ?? '';
}

// The payout transaction; undefined while pending.
function redemptionSettledTxRef(r: RedemptionDto): string | undefined {
  if (!r.settled) return undefined;
  return r.settled_signature ?? undefined;
}

function depositToTransaction(d: DepositDto): Transaction {
  return {
    id: `d-${d.id}`,
    type: 'deposit',
    amount: d.usdc_amount_raw / ATOMIC,
    vtokens: (d.settled_vtokens_minted_raw ?? 0) / ATOMIC,
    txHash: depositTxRef(d),
    timestamp: depositTimestamp(d),
    status: d.settled ? 'confirmed' : 'pending',
    investor: d.investor,
  };
}

function redemptionToTransaction(r: RedemptionDto): Transaction {
  // Once settled, prefer the *actual* USDC paid and vTokens burned
  // over the proposal-time `usdc_expected_raw` / `vtoken_amount_raw`.
  // The two diverge by exit fees and any price drift between proposal
  // and batch settle.
  const usdcRaw = r.settled_usdc_paid_raw ?? r.usdc_expected_raw;
  const vtokensRaw = r.settled_vtokens_burned_raw ?? r.vtoken_amount_raw;
  return {
    id: `r-${r.id}`,
    type: 'withdrawal',
    amount: usdcRaw / ATOMIC,
    vtokens: vtokensRaw / ATOMIC,
    txHash: redemptionTxRef(r),
    timestamp: redemptionTimestamp(r),
    status: r.settled ? 'confirmed' : 'pending',
    investor: r.investor,
  };
}

// IMPORTANT: the row `id` must use the on-chain `proposal_id` (not
// the indexer's auto-increment row id) so chain-direct and
// indexer-derived rows can be deduped by id in api.portfolio-history.
// The on-chain proposal_id is per-investor unique within a kind,
// which matches the chain reader's id scheme.
function depositToPortfolio(d: DepositDto): PortfolioTransaction {
  const ts = depositTimestamp(d);
  const minted = d.settled_vtokens_minted_raw;
  const entryFee = d.investment_settled_fee_profit_raw;
  // Settle price = USDC net of the entry fee per vToken minted.
  const vtokenPrice = minted !== null && minted > 0 ? (d.usdc_amount_raw - (entryFee ?? 0)) / minted : undefined;
  return {
    id: `deposit-${d.proposal_id}`,
    txHash: depositTxRef(d),
    type: 'deposit',
    amount: d.usdc_amount_raw / ATOMIC,
    vtokenAmount: minted !== null ? minted / ATOMIC : undefined,
    vtokenPrice,
    navRate: vtokenPrice,
    fees: entryFee !== null ? entryFee / ATOMIC : undefined,
    date: ts,
    timestamp: ts,
    requestedDate: ts,
    settledDate: depositSettledTimestamp(d),
    status: d.settled ? 'completed' : 'processing',
  };
}

function redemptionToPortfolio(r: RedemptionDto): PortfolioTransaction {
  const ts = redemptionTimestamp(r);
  // Same divergence as `redemptionToTransaction` — show what was
  // actually paid once we have the settled numbers.
  const usdcRaw = r.settled_usdc_paid_raw ?? r.usdc_expected_raw;
  const vtokensRaw = r.settled_vtokens_burned_raw ?? r.vtoken_amount_raw;
  const vtokenPrice = r.settled_vtoken_price_raw !== null ? r.settled_vtoken_price_raw / ATOMIC : undefined;
  return {
    id: `redeem-${r.proposal_id}`,
    txHash: redemptionTxRef(r),
    settledTxHash: redemptionSettledTxRef(r),
    type: 'redeem',
    amount: usdcRaw / ATOMIC,
    vtokenAmount: vtokensRaw / ATOMIC,
    vtokenPrice,
    navRate: vtokenPrice,
    fees: r.redemption_settled_exit_fee_raw !== null ? r.redemption_settled_exit_fee_raw / ATOMIC : undefined,
    date: ts,
    timestamp: ts,
    requestedDate: ts,
    settledDate: redemptionSettledTimestamp(r),
    status: r.settled ? 'completed' : 'processing',
  };
}

function tsDesc<T extends { timestamp: string }>(a: T, b: T): number {
  return (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0);
}

/**
 * Vault-wide recent activity — merges deposits + redemptions
 * (each endpoint without `settled` filter returns both pending
 * and settled rows). Returns null on failure so the loader can
 * fall back to mock.
 */
/**
 * Vault-wide recent activity. Without an `?investor=` query param on
 * the indexer (open question for the protocol team), we fetch a wide
 * page so that consumers like `/vault`'s per-wallet filter find your
 * rows even when the simulator is generating heavy ambient traffic.
 * 500 deposits + 500 redemptions is light JSON for a localnet and the
 * indexer's PaginatedResponse stays a single round-trip per side.
 */
export async function fetchVaultActivity(limit = 500): Promise<Transaction[] | null> {
  const [deposits, redemptions] = await Promise.all([
    getJson<PaginatedResponse<DepositDto>>(`/api/deposits?limit=${limit}`),
    getJson<PaginatedResponse<RedemptionDto>>(`/api/redemptions?limit=${limit}`),
  ]);
  if (!deposits || !redemptions) return null;
  const merged: Transaction[] = [...deposits.items.map(depositToTransaction), ...redemptions.items.map(redemptionToTransaction)];
  merged.sort(tsDesc);
  return merged;
}

/**
 * Vault-wide total of unsettled, unrejected deposit USDC (gross, in UI
 * dollars), for TVL. Returns null on any indexer failure.
 */
export async function fetchPendingDepositUsd(limit = 500): Promise<number | null> {
  const deposits = await getJson<PaginatedResponse<DepositDto>>(`/api/deposits?limit=${limit}`);
  if (!deposits) return null;
  return deposits.items.filter((d) => !d.settled && !d.rejected).reduce((sum, d) => sum + d.usdc_amount_raw / ATOMIC, 0);
}

/**
 * Per-investor finalized + pending history for the portfolio page.
 * Until the indexer accepts an `?investor=` param on /api/deposits
 * and /api/redemptions, we fetch a capped page (200 each) and
 * filter client-side. Acceptable for the dev stack; flagged in
 * INTEGRATION_PLAN.md for the protocol team.
 */
export async function fetchInvestorHistory(investor: string, limit = 50): Promise<PortfolioTransaction[] | null> {
  const scope = `&investor=${encodeURIComponent(investor)}`;
  const [deposits, redemptions] = await Promise.all([
    getJson<PaginatedResponse<DepositDto>>(`/api/deposits?limit=${INVESTOR_FILTER_FETCH_CAP}${scope}`),
    getJson<PaginatedResponse<RedemptionDto>>(`/api/redemptions?limit=${INVESTOR_FILTER_FETCH_CAP}${scope}`),
  ]);
  if (!deposits || !redemptions) return null;
  const merged: PortfolioTransaction[] = [
    ...deposits.items.filter((d) => d.investor === investor).map(depositToPortfolio),
    ...redemptions.items.filter((r) => r.investor === investor).map(redemptionToPortfolio),
  ];
  merged.sort(tsDesc);
  return merged.slice(0, limit);
}

/** Split a mapped activity list into finalized vs in-flight buckets. */
export function splitActivity(transactions: Transaction[]): {
  recent: Transaction[];
  pending: Transaction[];
} {
  const recent: Transaction[] = [];
  const pending: Transaction[] = [];
  for (const tx of transactions) {
    if (tx.status === 'confirmed' || tx.status === 'failed') recent.push(tx);
    else pending.push(tx);
  }
  return { recent, pending };
}
