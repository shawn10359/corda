import { describe, expect, it } from 'vitest';
import type { InvestorPnlDailyPoint } from '@/lib/indexer/pnl';
import { deriveInvestorPnlSeries } from '@/lib/indexer/pnlSeries';

function point(overrides: Partial<InvestorPnlDailyPoint>): InvestorPnlDailyPoint {
  return {
    date: '2026-01-01',
    valueUsd: 1000,
    cumulativeDepositsSettledUsd: 0,
    cumulativeRedemptionsSettledUsd: 0,
    ...overrides,
  };
}

describe('deriveInvestorPnlSeries', () => {
  it('reads zero PnL on the deposit day when the closing mark exactly matches cost basis', () => {
    const result = deriveInvestorPnlSeries([
      // $1000 deposited and marked at exactly $1000 the same day — no gain yet.
      point({ date: '2026-08-21', valueUsd: 1000, cumulativeDepositsSettledUsd: 1000 }),
      point({ date: '2026-08-28', valueUsd: 1050, cumulativeDepositsSettledUsd: 1000 }),
    ]);

    expect(result.points).toEqual([
      { date: '2026-08-21', cumulativePnlUsd: 0, valueUsd: 1000 },
      { date: '2026-08-28', cumulativePnlUsd: 50, valueUsd: 1050 },
    ]);
  });

  it('credits price movement that happens on the deposit day itself, not just on later days', () => {
    // $1000 deposited, but the vault's price moved before that day's closing NAV mark, so the
    // first snapshot is already worth $1005 — a real $5 of gain that belongs to the investor,
    // not a baseline artifact to be zeroed out. Regression for the bug where `points[0]` was
    // used as the zero baseline instead of a true zero: that made this day read as $0 PnL and
    // silently dropped the $5, understating every later point by the same $5 too.
    const result = deriveInvestorPnlSeries([
      point({ date: '2026-08-21', valueUsd: 1005, cumulativeDepositsSettledUsd: 1000 }),
      point({ date: '2026-08-28', valueUsd: 1050, cumulativeDepositsSettledUsd: 1000 }),
    ]);

    expect(result.points).toEqual([
      { date: '2026-08-21', cumulativePnlUsd: 5, valueUsd: 1005 },
      { date: '2026-08-28', cumulativePnlUsd: 50, valueUsd: 1050 },
    ]);
  });

  it('returns one point per day, not a coarse reconstruction', () => {
    const daily = Array.from({ length: 7 }, (_, i) => point({ date: `2026-08-2${i}`, valueUsd: 1000 + i * 5, cumulativeDepositsSettledUsd: 1000 }));

    const result = deriveInvestorPnlSeries(daily);

    expect(result.points).toHaveLength(7);
    expect(result.points.map((p) => p.date)).toEqual(daily.map((p) => p.date));
  });

  it('folds a settled cash flow between two points into the PnL instead of reading it as a price jump', () => {
    const result = deriveInvestorPnlSeries([
      point({ date: '2026-08-21', valueUsd: 1000, cumulativeDepositsSettledUsd: 1000 }),
      // A 200 USD deposit lands here: the raw value jumps by 200, but none of that is PnL.
      point({ date: '2026-08-22', valueUsd: 1203, cumulativeDepositsSettledUsd: 1200 }),
    ]);

    // (1203 - 0) - (1200 - 0) = 3, not the raw 203 value jump.
    expect(result.points[1].cumulativePnlUsd).toBe(3);
  });

  it('credits a settled redemption instead of reading it as a loss', () => {
    const result = deriveInvestorPnlSeries([
      point({ date: '2026-08-21', valueUsd: 1000, cumulativeDepositsSettledUsd: 1000 }),
      // A 100 USD redemption lands here: the raw value drops by 100, but that's cash out, not
      // a loss — it should net out of the PnL via cumulativeRedemptionsSettledUsd.
      point({
        date: '2026-08-22',
        valueUsd: 903,
        cumulativeDepositsSettledUsd: 1000,
        cumulativeRedemptionsSettledUsd: 100,
      }),
    ]);

    // (903 + 100) - 1000 = 3, not the raw -97 value drop.
    expect(result.points[1].cumulativePnlUsd).toBe(3);
  });

  it("passes valueUsd through unchanged — it's the position's own mark, not netted against cost", () => {
    const result = deriveInvestorPnlSeries([
      point({ date: '2026-08-21', valueUsd: 1005, cumulativeDepositsSettledUsd: 1000 }),
      point({ date: '2026-08-22', valueUsd: 1203, cumulativeDepositsSettledUsd: 1200 }),
    ]);

    expect(result.points.map((p) => p.valueUsd)).toEqual([1005, 1203]);
  });
});
