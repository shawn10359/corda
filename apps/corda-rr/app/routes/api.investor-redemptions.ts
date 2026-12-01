import type { Route } from './+types/api.investor-redemptions';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, requireWalletOwner } from '@/lib/privy-session.server';

/**
 * Per-investor redemption detail, distilled for FIFO yield consumption.
 *
 * Mirrors `api.investor-deposits.ts` — fetches a capped page of the
 * indexer's `/api/redemptions` and filters server-side by investor
 * until the indexer accepts `?investor=<pubkey>` (Quick Win #8 in
 * `PRODUCTION_TODO.WIP.md`).
 *
 * Returns 503 when the indexer is unreachable; 200 with
 * `{ redemptions: [] }` for a wallet with no redemption history.
 */

const REQUEST_TIMEOUT_MS = 4000;
const INVESTOR_FILTER_FETCH_CAP = 200;

interface PaginatedResponse<T> {
  total: number;
  limit: number;
  offset: number;
  items: T[];
}

interface IndexerRedemptionDto {
  id: string;
  investor: string;
  // Unsigned u64 decimal string — see the indexer's UnsignedLongAsStringSerializer.
  proposal_id: string;
  vtoken_amount_raw: number;
  usdc_expected_raw: number;
  settled_vtokens_burned_raw: number | null;
  settled_usdc_paid_raw: number | null;
  settled_vtoken_price_raw: number | null;
  redemption_settled_exit_fee_raw: number | null;
  on_chain_created_timestamp: string | null;
  on_chain_settled_timestamp: string | null;
  indexer_created_timestamp: string | null;
  indexer_settled_timestamp: string | null;
  /** Set once the curator cancels the redemption and returns its vTokens to the investor. */
  cancelled_activity_id: string | null;
  settled: boolean;
}

/** Wire shape returned to the UI. UI USDC + UI vToken units. */
export interface InvestorRedemptionRow {
  id: string;
  proposalId: string;
  settled: boolean;
  /** Cancelled by the curator: the vTokens went back to the wallet, so it never settles and is not pending. */
  cancelled: boolean;
  /** Requested vTokens, UI units. */
  vtokensRequested: number;
  /** Actually burned at settlement, UI units. `null` while pending. */
  vtokensBurned: number | null;
  /** Quoted USDC at proposal time, UI units. */
  usdcExpected: number;
  /** Actually paid out at settlement, UI units. `null` while pending. */
  stablecoinPaid: number | null;
  /** Exit fee deducted at settlement, UI units. `null` while pending. */
  exitFee: number | null;
  /** Unix epoch ms — `settledAt` when settled, else `createdAt`. */
  occurredAtMs: number;
  /** True iff `settled` and we have a settlement timestamp. */
  hasSettlementData: boolean;
}

const ATOMIC = 1_000_000;

function getIndexerUrl(): string | null {
  const raw = (process.env.INDEXER_URL ?? '').trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

function toMs(s: string | null): number {
  if (!s) return 0;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : 0;
}

function rawToUi(v: number | null): number | null {
  return v === null ? null : Number(v) / ATOMIC;
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const investor = (url.searchParams.get('investor') ?? '').trim();
  if (!investor) {
    return Response.json({ error: 'missing_investor' }, { status: 400 });
  }

  try {
    await requireWalletOwner(request, investor);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[GET /api/investor-redemptions] ${error.code}: ${error.message}`);
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }

  const base = getIndexerUrl();
  if (!base) {
    return Response.json({ error: 'indexer_unavailable' }, { status: 503 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let raw: PaginatedResponse<IndexerRedemptionDto> | null = null;
  try {
    const res = await fetch(`${base}/api/redemptions?limit=${INVESTOR_FILTER_FETCH_CAP}&includeSettled=true` + `&investor=${encodeURIComponent(investor)}`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      return apiError('indexer_error', 502, `GET /api/investor-redemptions: indexer returned ${res.status}`);
    }
    raw = (await res.json()) as PaginatedResponse<IndexerRedemptionDto>;
  } catch (err) {
    return apiError('indexer_unreachable', 502, 'GET /api/investor-redemptions', err);
  } finally {
    clearTimeout(timer);
  }

  const redemptions: InvestorRedemptionRow[] = raw.items
    .filter((r) => r.investor === investor)
    .map((r): InvestorRedemptionRow => {
      const settledAtMs = toMs(r.on_chain_settled_timestamp ?? r.indexer_settled_timestamp);
      const createdAtMs = toMs(r.on_chain_created_timestamp ?? r.indexer_created_timestamp);
      const occurredAtMs = settledAtMs > 0 ? settledAtMs : createdAtMs;
      return {
        id: r.id,
        proposalId: r.proposal_id,
        settled: r.settled,
        cancelled: r.cancelled_activity_id != null,
        vtokensRequested: Number(r.vtoken_amount_raw) / ATOMIC,
        vtokensBurned: rawToUi(r.settled_vtokens_burned_raw),
        usdcExpected: Number(r.usdc_expected_raw) / ATOMIC,
        stablecoinPaid: rawToUi(r.settled_usdc_paid_raw),
        exitFee: rawToUi(r.redemption_settled_exit_fee_raw),
        occurredAtMs,
        hasSettlementData: r.settled && settledAtMs > 0,
      };
    });

  return Response.json({
    redemptions,
    truncated: raw.total > INVESTOR_FILTER_FETCH_CAP,
    fetched: raw.items.length,
  });
}
