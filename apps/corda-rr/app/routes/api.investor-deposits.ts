import type { Route } from './+types/api.investor-deposits';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, requireWalletOwner } from '@/lib/privy-session.server';

/**
 * Per-investor deposit detail, distilled for yield computation.
 *
 * Scoped at the indexer with `?investor=<pubkey>`, so only this
 * investor's rows cross the wire; the route caps the page and returns
 * fields `src/lib/yield.ts::computeInvestorYield` needs. Identical
 * pattern to `api.portfolio-history` for symmetry.
 *
 * Returns 503 when the indexer is unreachable; 200 with
 * `{ deposits: [] }` for a wallet that just has no deposits yet.
 */

const REQUEST_TIMEOUT_MS = 4000;
/** Page cap for one investor's rows, now that the indexer filters by investor. */
const INVESTOR_FILTER_FETCH_CAP = 200;

interface PaginatedResponse<T> {
  total: number;
  limit: number;
  offset: number;
  items: T[];
}

interface IndexerDepositDto {
  id: string;
  investor: string;
  // Unsigned u64 decimal string — see the indexer's UnsignedLongAsStringSerializer.
  proposal_id: string;
  usdc_amount_raw: number;
  settled_vtokens_minted_raw: number | null;
  investment_settled_fee_profit_raw: number | null;
  on_chain_deposit_timestamp: string | null;
  on_chain_settlement_timestamp: string | null;
  indexer_deposit_timestamp: string | null;
  indexer_settlement_timestamp: string | null;
  settled: boolean;
}

/** Wire shape returned to the UI. UI USDC + UI vToken units. */
export interface InvestorDepositRow {
  id: string;
  proposalId: string;
  settled: boolean;
  /** UI USDC (e.g. 1000 for $1,000). */
  stablecoinAmount: number;
  /** UI vTokens (e.g. 980.39). `null` while pending. */
  vtokensMinted: number | null;
  /** Unix epoch ms — `settledAt` if settled, else `createdAt`. */
  occurredAtMs: number;
  /** True when `settled === true` AND we have a settlement timestamp.
   *  Distinct from `settled` for the rare race where the indexer marks
   *  `settled=true` before backfilling timestamps. */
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
      console.warn(`[GET /api/investor-deposits] ${error.code}: ${error.message}`);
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
  let raw: PaginatedResponse<IndexerDepositDto> | null = null;
  try {
    const res = await fetch(`${base}/api/deposits?limit=${INVESTOR_FILTER_FETCH_CAP}` + `&investor=${encodeURIComponent(investor)}`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      return apiError('indexer_error', 502, `GET /api/investor-deposits: indexer returned ${res.status}`);
    }
    raw = (await res.json()) as PaginatedResponse<IndexerDepositDto>;
  } catch (err) {
    return apiError('indexer_unreachable', 502, 'GET /api/investor-deposits', err);
  } finally {
    clearTimeout(timer);
  }

  const deposits: InvestorDepositRow[] = raw.items
    .filter((d) => d.investor === investor)
    .map((d): InvestorDepositRow => {
      const settledAtMs = toMs(d.on_chain_settlement_timestamp ?? d.indexer_settlement_timestamp);
      const createdAtMs = toMs(d.on_chain_deposit_timestamp ?? d.indexer_deposit_timestamp);
      const occurredAtMs = settledAtMs > 0 ? settledAtMs : createdAtMs;
      return {
        id: d.id,
        proposalId: d.proposal_id,
        settled: d.settled,
        stablecoinAmount: Number(d.usdc_amount_raw) / ATOMIC,
        vtokensMinted: d.settled_vtokens_minted_raw !== null ? Number(d.settled_vtokens_minted_raw) / ATOMIC : null,
        occurredAtMs,
        hasSettlementData: d.settled && settledAtMs > 0,
      };
    });

  // Surface enough metadata for the client to know it's working
  // against the capped page rather than the full history.
  return Response.json({
    deposits,
    truncated: raw.total > INVESTOR_FILTER_FETCH_CAP,
    fetched: raw.items.length,
  });
}
