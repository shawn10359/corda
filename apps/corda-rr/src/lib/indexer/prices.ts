/* ══════════════════════════════════════════════════════════════
   INDEXER vToken PRICE SERIES
   ------------------------------------------------------------
   Server-side fetcher for `/api/vtoken/prices`. Each row in the
   indexer table is captured at a settlement event
   (InvestmentSettled, RedemptionSettled, DepositRedemptionOffset)
   — i.e. every time the oracle's NAV is observed against a real
   transaction, the indexer derives a `vtoken_price_event` row.

   Returns the series ordered chronologically (oldest → newest),
   which is what `src/lib/yield.ts`'s `computeItdReturn`/
   `computeLaunchReturn` expect.
   Returns null on failure so callers can degrade gracefully to
   a mock (or to "—" in the UI).
   ══════════════════════════════════════════════════════════════ */

import type { PricePoint } from '@/lib/yield';

const REQUEST_TIMEOUT_MS = 4000;

interface PaginatedResponse<T> {
  total: number;
  limit: number;
  offset: number;
  items: T[];
}

interface VtokenPriceEventDto {
  id: string;
  mint: string;
  price_raw: number;
  source_event_type: string;
  activity_id: number;
  signature: string;
  slot: number;
  on_chain_timestamp: string | null;
  indexer_updated_at: string | null;
}

function getIndexerUrl(): string | null {
  const raw = typeof process !== 'undefined' ? process.env?.INDEXER_URL : undefined;
  const trimmed = (raw ?? '').trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : null;
}

/**
 * Fetch the vToken price time series for a vault, identified by its vToken
 * `mint` — required, as the indexer scopes the series by mint. Resolve it from
 * `vault-reads.ts` (`VaultChainState.vtokenMint`) or `/v1/vault/{id}`
 * (investor-backend).
 *
 * `priceDecimals` scales the raw u64 price into UI dollars — the indexer
 * endpoint doesn't carry decimals on every row. Matches the simulator and
 * oracle_wrapper convention of 6.
 */
export async function fetchVtokenPriceSeries(mint: string, priceDecimals: number, limit = 500): Promise<PricePoint[] | null> {
  const base = getIndexerUrl();
  if (!base || !mint) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/api/vtoken/prices?mint=${encodeURIComponent(mint)}&limit=${limit}`, { signal: controller.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as PaginatedResponse<VtokenPriceEventDto>;
    const scale = Math.pow(10, priceDecimals);
    // Indexer paginates newest-first; sort ascending so consumers
    // can walk the series in chronological order.
    return body.items
      .map((row) => {
        const ts = Date.parse(row.on_chain_timestamp ?? '');
        return {
          timestamp: Number.isFinite(ts) ? ts : 0,
          price: row.price_raw / scale,
        };
      })
      .filter((p) => p.timestamp > 0 && p.price > 0)
      .sort((a, b) => a.timestamp - b.timestamp);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface VtokenDailyNavDto {
  date: string;
  price_raw: number;
  source_event_type: string;
  timestamp: string;
}

interface VtokenDailyNavResponse {
  mint: string;
  items: VtokenDailyNavDto[];
}

/**
 * Fetch the vToken's NAV per UTC day from `/api/vtoken/nav`, oldest first:
 * the oracle's price on days it priced, otherwise the day's latest
 * settlement price — the same valuation the indexer's PnL uses. Prefer this
 * over `fetchVtokenPriceSeries` for returns: that one lists every recorded
 * price, so a settlement executed after the day's oracle push would end
 * the series at its own price rather than the NAV.
 *
 * Each point is timed by the day's last recorded price. Returns null on
 * failure, like `fetchVtokenPriceSeries`.
 */
export async function fetchVtokenNavSeries(mint: string, priceDecimals: number): Promise<PricePoint[] | null> {
  const base = getIndexerUrl();
  if (!base || !mint) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/api/vtoken/nav?mint=${encodeURIComponent(mint)}`, { signal: controller.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as VtokenDailyNavResponse;
    const scale = Math.pow(10, priceDecimals);
    return body.items
      .map((row) => {
        const ts = Date.parse(row.timestamp);
        return {
          timestamp: Number.isFinite(ts) ? ts : 0,
          price: row.price_raw / scale,
        };
      })
      .filter((p) => p.timestamp > 0 && p.price > 0)
      .sort((a, b) => a.timestamp - b.timestamp);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
