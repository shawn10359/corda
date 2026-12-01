/* ══════════════════════════════════════════════════════════════
   INVESTOR PNL SERIES
   ------------------------------------------------------------
   Day-by-day cumulative PnL for the "PnL over time" chart, derived
   directly from the real daily points `pnl.ts` fetches from the
   indexer's `/api/investor/pnl/daily` — one point per NAV date, not a
   coarse reconstruction from a handful of window endpoints.

   Every point's `cumulativePnlUsd` is computed against a true zero —
   no position, no value, nothing deposited or redeemed yet — via
   `pnlBetween(ZERO_POINT, p)` (see `pnl.ts`'s module doc for the
   formula). This is NOT the same as treating `points[0]` itself as
   the baseline: `points[0]` already has a nonzero `valueUsd` (the
   investor has a live position by the time the first daily snapshot
   is struck) and a nonzero `cumulativeDepositsSettledUsd`, so
   `pnlBetween(points[0], points[0])` is trivially 0 regardless of
   what actually happened between the deposit landing and that day's
   closing NAV mark — silently dropping same-day price movement
   instead of crediting it. `cumulativeDepositsSettledUsd`/
   `cumulativeRedemptionsSettledUsd` are running totals since the
   investor's true first activity (see the `investor_pnl_daily_snapshot`
   migration's own comment), so zeroing `start` outright — rather than
   substituting in a real row — is both simpler and correct even when
   the fetched `points` window is clamped (e.g. to 365 days) and
   doesn't reach all the way back to the investor's actual inception.

   A deposit or redemption strictly between two points is still
   correctly folded in via `pnlBetween` rather than misread as a pure
   price jump — that part is unchanged.

   `valueUsd` rides along unchanged from the source point — no netting
   applied — so a caller that wants "what was my position worth" (the
   `PortfolioChart` line) rather than "how much have I made" (its
   headline figure) has both numbers from the one series, instead of
   the client having to re-fetch or re-derive either.
   ══════════════════════════════════════════════════════════════ */

import { type InvestorPnlDailyPoint, pnlBetween } from '@/lib/indexer/pnl';

export interface PnlSeriesPoint {
  /** ISO calendar date (UTC), e.g. "2026-07-27". One point per business day. */
  date: string;
  /** Cumulative PnL as of this date, UI USDC. Can be negative. */
  cumulativePnlUsd: number;
  /** Position value as of this date (balance × that day's NAV), UI USDC.
   *  Never negative in practice. Passed through unchanged from the source
   *  point — see the module doc above for why this rides alongside
   *  `cumulativePnlUsd` rather than living in a separate series. */
  valueUsd: number;
}

export interface InvestorPnlSeriesResult {
  /** Ascending by date. */
  points: PnlSeriesPoint[];
}

/** No position, no value, nothing moved yet — the true zero `pnlBetween` measures every
 *  point against. `date` is unused by `pnlBetween` and left empty. */
const ZERO_POINT: InvestorPnlDailyPoint = {
  date: '',
  valueUsd: 0,
  cumulativeDepositsSettledUsd: 0,
  cumulativeRedemptionsSettledUsd: 0,
};

/** `points` must be non-empty and ascending by date — see `pnl.ts::fetchInvestorPnlDaily`. */
export function deriveInvestorPnlSeries(points: InvestorPnlDailyPoint[]): InvestorPnlSeriesResult {
  return {
    points: points.map((p) => ({
      date: p.date,
      cumulativePnlUsd: pnlBetween(ZERO_POINT, p),
      valueUsd: p.valueUsd,
    })),
  };
}
