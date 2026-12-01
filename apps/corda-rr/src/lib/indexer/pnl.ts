/* ══════════════════════════════════════════════════════════════
   INDEXER INVESTOR PNL
   ------------------------------------------------------------
   Server-side fetcher for the indexer's daily PnL points and window
   summaries (`/api/investor/pnl/daily`), backed by
   `investor_pnl_daily_snapshot` — one row per NAV date. The vault
   prices its vToken once a day, so PnL between any two points is a
   plain point-to-point diff, not a time-weighted return:

     pnl = (endValue - startValue) + redemptionsSettledInWindow
                                    - depositsSettledInWindow

   One fetch, requesting the largest window (365 days), gets every
   real daily point that window has — a superset of the 30-day and
   5-business-day windows, so `pnlSeries.ts` can build the chart from
   the exact same real per-day list instead of a coarse reconstruction
   — AND the indexer's own pre-computed summary for all three windows
   (`windows`, in the same response), so this module never has to
   reimplement "which row is N business/calendar days back" itself.
   That used to be duplicated here (see git history of `windowStart`)
   — two independent implementations of the same date-window rule that
   agreed today but had nothing keeping them agreeing tomorrow. Reading
   the indexer's own answer instead removes the second implementation.

   Returns null when the indexer URL is unset, a required argument is
   empty, the indexer 404s (no daily snapshot yet — nothing to show),
   or the request hard-fails (timeout, non-OK, unreachable) — callers
   degrade to "no data" rather than partial data in every case, since
   a single fetch now stands for what used to be three independent
   ones.
   ══════════════════════════════════════════════════════════════ */

const REQUEST_TIMEOUT_MS = 4000;
const PRICE_PRECISION = 1_000_000;

interface IndexerPnlDailyPointDto {
  date: string;
  value_usdc_raw: number;
  cumulative_deposits_settled_usdc_raw: number;
  cumulative_redemptions_settled_usdc_raw: number;
}

interface IndexerPnlWindowSummaryDto {
  available: boolean;
  start_date: string | null;
  end_date: string | null;
  start_value_usdc_raw: number | null;
  end_value_usdc_raw: number | null;
  deposits_settled_usdc_raw: number | null;
  redemptions_settled_usdc_raw: number | null;
  pnl_usdc_raw: number | null;
}

interface IndexerPnlWindowsDto {
  last_5_business_days: IndexerPnlWindowSummaryDto;
  last_30_days: IndexerPnlWindowSummaryDto;
  last_365_days: IndexerPnlWindowSummaryDto;
}

interface IndexerPnlDailySeriesDto {
  investor: string;
  mint: string;
  window: string;
  windows: IndexerPnlWindowsDto;
  points: IndexerPnlDailyPointDto[];
}

/** One real daily NAV snapshot. UI USDC units throughout (not atomic). */
export interface InvestorPnlDailyPoint {
  date: string;
  valueUsd: number;
  cumulativeDepositsSettledUsd: number;
  cumulativeRedemptionsSettledUsd: number;
}

/** One window's summary — computed by the indexer, not derived client-side; see `mapWindows`. */
export interface InvestorPnlWindowResult {
  available: boolean;
  startDate: string | null;
  endDate: string | null;
  startValueUsd: number | null;
  endValueUsd: number | null;
  depositsSettledUsd: number | null;
  redemptionsSettledUsd: number | null;
  pnlUsd: number | null;
}

export interface InvestorPnlWindows {
  last5BusinessDays: InvestorPnlWindowResult;
  last30Days: InvestorPnlWindowResult;
  last365Days: InvestorPnlWindowResult;
}

/** Same three values the indexer's own `/api/investor/pnl/daily?window=` accepts. */
export const PNL_WINDOW_KEYS = ['last-5-business-days', 'last-30-days', 'last-365-days'] as const;
export type PnlWindowKey = (typeof PNL_WINDOW_KEYS)[number];

function getIndexerUrl(): string | null {
  const raw = (process.env.INDEXER_URL ?? '').trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

/** Result of {@link fetchInvestorPnlDaily}: the raw daily series plus the indexer's own
 *  pre-computed summary for all three windows. */
export interface InvestorPnlDaily {
  /** Ascending by date, clamped to the last 365 calendar days (or the investor's earliest
   *  snapshot, whichever is more recent). */
  points: InvestorPnlDailyPoint[];
  windows: InvestorPnlWindows;
}

/**
 * Fetches every daily PnL point the indexer has for `investor` against `mint` (the vault's
 * vToken mint) — ascending by date — plus the indexer's own summary for all three windows,
 * computed from that same data (see the module doc above for why that matters).
 */
export async function fetchInvestorPnlDaily(investor: string, mint: string): Promise<InvestorPnlDaily | null> {
  const base = getIndexerUrl();
  if (!base || !investor || !mint) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(
      `${base}/api/investor/pnl/daily` + `?investor=${encodeURIComponent(investor)}&mint=${encodeURIComponent(mint)}&window=last-365-days`,
      { signal: controller.signal }
    );
    // A 404 (no daily snapshot yet) and any other non-OK status both mean "nothing to
    // show" here — unlike the old per-window fetch, there is no partial result to preserve.
    if (!res.ok) return null;
    const dto = (await res.json()) as IndexerPnlDailySeriesDto;
    return {
      points: dto.points.map((p) => ({
        date: p.date,
        valueUsd: Number(p.value_usdc_raw) / PRICE_PRECISION,
        cumulativeDepositsSettledUsd: Number(p.cumulative_deposits_settled_usdc_raw) / PRICE_PRECISION,
        cumulativeRedemptionsSettledUsd: Number(p.cumulative_redemptions_settled_usdc_raw) / PRICE_PRECISION,
      })),
      windows: mapWindows(dto.windows),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Simple point-to-point PnL between two daily points — see the module doc above for the formula. */
export function pnlBetween(start: InvestorPnlDailyPoint, end: InvestorPnlDailyPoint): number {
  return (
    end.valueUsd -
    start.valueUsd +
    (end.cumulativeRedemptionsSettledUsd - start.cumulativeRedemptionsSettledUsd) -
    (end.cumulativeDepositsSettledUsd - start.cumulativeDepositsSettledUsd)
  );
}

const UNAVAILABLE: InvestorPnlWindowResult = {
  available: false,
  startDate: null,
  endDate: null,
  startValueUsd: null,
  endValueUsd: null,
  depositsSettledUsd: null,
  redemptionsSettledUsd: null,
  pnlUsd: null,
};

/** Atomic → UI USDC for one window's summary — no date/window logic here, that's the indexer's job. */
function mapWindowSummary(dto: IndexerPnlWindowSummaryDto): InvestorPnlWindowResult {
  if (!dto.available) return UNAVAILABLE;
  return {
    available: true,
    startDate: dto.start_date,
    endDate: dto.end_date,
    startValueUsd: Number(dto.start_value_usdc_raw) / PRICE_PRECISION,
    endValueUsd: Number(dto.end_value_usdc_raw) / PRICE_PRECISION,
    depositsSettledUsd: Number(dto.deposits_settled_usdc_raw) / PRICE_PRECISION,
    redemptionsSettledUsd: Number(dto.redemptions_settled_usdc_raw) / PRICE_PRECISION,
    pnlUsd: Number(dto.pnl_usdc_raw) / PRICE_PRECISION,
  };
}

function mapWindows(dto: IndexerPnlWindowsDto): InvestorPnlWindows {
  return {
    last5BusinessDays: mapWindowSummary(dto.last_5_business_days),
    last30Days: mapWindowSummary(dto.last_30_days),
    last365Days: mapWindowSummary(dto.last_365_days),
  };
}

const WINDOW_RESULT_KEY: Record<PnlWindowKey, keyof InvestorPnlWindows> = {
  'last-5-business-days': 'last5BusinessDays',
  'last-30-days': 'last30Days',
  'last-365-days': 'last365Days',
};

/**
 * The real daily points within `window`, ascending — a sub-slice of `points`, located by
 * matching `windows`' own reported `startDate` rather than recomputing it (see the module doc
 * above). Falls back to just the last point when that window is `unavailable` (start and end
 * would be the same row), or to the whole list if `startDate` doesn't match any point in
 * `points` (shouldn't happen — both come from the same indexer response).
 */
export function sliceToWindow(points: InvestorPnlDailyPoint[], windows: InvestorPnlWindows, window: PnlWindowKey): InvestorPnlDailyPoint[] {
  const summary = windows[WINDOW_RESULT_KEY[window]];
  if (summary.startDate === null) return points.slice(-1);
  const startIndex = points.findIndex((p) => p.date === summary.startDate);
  return startIndex >= 0 ? points.slice(startIndex) : points;
}
