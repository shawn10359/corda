import { describe, expect, it } from 'vitest';
import { computeInvestorYield, computeItdReturn, computeLaunchReturn } from '@/lib/yield';

const ts = (iso: string) => Date.parse(iso);

/** What the loader would see at `nowIso`: updates up to and including that moment. */
const asOf = (series: { timestamp: number; price: number }[], nowIso: string) => series.filter((p) => p.timestamp <= Date.parse(nowIso));

/** One price update per business day from `startIso`, +0.1% a day. */
function businessDaySeries(startIso: string, days: number) {
  const out = [];
  let d = Date.parse(startIso);
  let price = 1;
  while (out.length < days) {
    const dow = new Date(d).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      out.push({ timestamp: d, price });
      price *= 1.001;
    }
    d += 86_400_000;
  }
  return out;
}

describe('computeLaunchReturn', () => {
  const launch = { timestamp: ts('2026-11-16T12:00:00Z'), price: 1 };

  it('ignores price updates before launch', () => {
    const series = [{ timestamp: ts('2026-11-10T12:00:00Z'), price: 0.5 }, launch];
    expect(computeLaunchReturn(series, 'launch', ts('2026-11-20T00:00:00Z'))).toBeNull();
    const later = [...series, { timestamp: ts('2026-11-17T12:00:00Z'), price: 1.02 }];
    const r = computeLaunchReturn(later, 'launch', ts('2026-11-20T00:00:00Z'))!;
    expect(r.value).toBeCloseTo(2, 10);
    expect(r.fromMs).toBe(launch.timestamp);
  });

  it('is N/A with no series, a single update, or none after launch', () => {
    const now = ts('2026-11-20T00:00:00Z');
    expect(computeLaunchReturn([], 'launch', now)).toBeNull();
    expect(computeLaunchReturn([launch], 'launch', now)).toBeNull();
    expect(computeLaunchReturn([launch], 'ytd', now)).toBeNull();
  });

  it('shows 7 days only from 23 Nov 2026, and 30 days only from 16 Dec 2026', () => {
    const all = businessDaySeries('2026-11-16T12:00:00Z', 40);
    const series = (nowIso: string) => asOf(all, nowIso);
    expect(computeLaunchReturn(series('2026-11-22T12:00:00Z'), '7d', ts('2026-11-22T12:00:00Z'))).toBeNull();
    const d7 = computeLaunchReturn(series('2026-11-23T12:00:00Z'), '7d', ts('2026-11-23T12:00:00Z'))!;
    expect(d7.fromMs).toBe(ts('2026-11-16T12:00:00Z'));
    expect(d7.throughMs).toBe(ts('2026-11-23T12:00:00Z'));
    expect(computeLaunchReturn(series('2026-12-15T12:00:00Z'), '30d', ts('2026-12-15T12:00:00Z'))).toBeNull();
    const d30 = computeLaunchReturn(series('2026-12-16T12:00:00Z'), '30d', ts('2026-12-16T12:00:00Z'))!;
    expect(d30.fromMs).toBe(ts('2026-11-16T12:00:00Z'));
  });

  it('starts each period at the last update on or before its start date', () => {
    const series = businessDaySeries('2026-11-16T12:00:00Z', 40);
    // 30 days back from Mon 21 Dec is Sat 21 Nov → last update on or before is Fri 20 Nov.
    const r = computeLaunchReturn(series, '30d', ts('2026-12-21T12:00:00Z'))!;
    expect(r.fromMs).toBe(ts('2026-11-20T12:00:00Z'));
  });

  it('equals return since launch throughout 2026', () => {
    const series = businessDaySeries('2026-11-16T12:00:00Z', 30);
    for (const now of ['2026-11-24', '2026-12-01', '2026-12-31']) {
      const at = ts(`${now}T18:00:00Z`);
      expect(computeLaunchReturn(series, 'ytd', at)).toEqual(computeLaunchReturn(series, 'launch', at));
    }
  });

  it('counts YTD from 1 Jan from 2027', () => {
    const series = businessDaySeries('2026-11-16T12:00:00Z', 60);
    const at = ts('2027-01-20T00:00:00Z');
    const ytd = computeLaunchReturn(series, 'ytd', at)!;
    expect(ytd.fromMs).toBe(ts('2027-01-01T12:00:00Z'));
    expect(ytd.value).not.toBe(computeLaunchReturn(series, 'launch', at)!.value);
  });

  it('does not depend on series order', () => {
    const series = businessDaySeries('2026-11-16T12:00:00Z', 10);
    const now = ts('2026-11-30T00:00:00Z');
    expect(computeLaunchReturn([...series].reverse(), 'launch', now)).toEqual(computeLaunchReturn(series, 'launch', now));
  });
});

describe('computeItdReturn', () => {
  it('is insufficient with fewer than 2 observations', () => {
    expect(computeItdReturn([]).insufficient).toBe(true);
    expect(computeItdReturn([{ timestamp: ts('2026-10-01T00:00:00Z'), price: 1 }]).insufficient).toBe(true);
  });

  it('computes cumulative return from inception to the latest price', () => {
    const result = computeItdReturn([
      { timestamp: ts('2026-10-01T00:00:00Z'), price: 1.0 },
      { timestamp: ts('2026-10-20T00:00:00Z'), price: 1.05 },
    ]);
    expect(result.insufficient).toBe(false);
    expect(result.value).toBeCloseTo(5, 5);
  });
});

// Same shape as scripts/run-investor-pnl-seed.sh's "late-entry" / "matched-entry"
// scenarios — this is the investor-specific, money-weighted formula behind portfolio's Yield%,
// as distinct from the vault-level, price-only computeItdReturn above that /vault's Cumulative Return
// uses. Same underlying price move both times however the deposit's timing differs.
describe('computeInvestorYield', () => {
  const inceptionPrice = { timestamp: ts('2024-12-27T00:00:00Z'), price: 1.0 };
  const nowTs = ts('2026-09-21T23:59:00Z');
  const nowPrice = { timestamp: nowTs, price: 1.365 };

  it("late entry: return lands far below the vault's ITD when the deposit arrives most of the way through the price move", () => {
    const vaultItd = computeItdReturn([inceptionPrice, nowPrice]);
    expect(vaultItd.value).toBeCloseTo(36.5, 5);

    // $132 for 100 vTokens — NAV $1.32 at settlement, not the vault's $1.00
    // inception price — settled 3 days before "now".
    const deposits = [
      {
        id: 'd1',
        stablecoinAmount: 132,
        vtokensReceived: 100,
        settledAtMs: ts('2026-09-18T00:00:00Z'),
      },
    ];
    const investorYield = computeInvestorYield(deposits, [], 1.365, nowTs);

    expect(investorYield.totalReturnPercent).toBeCloseTo(((100 * 1.365 - 132) / 132) * 100, 5);
    // The gap is the whole point: this investor's own return is nowhere
    // near the vault's inception-to-date price return.
    expect(investorYield.totalReturnPercent).toBeLessThan(vaultItd.value / 5);
  });

  it("matched entry: return equals the vault's ITD when the deposit lands at inception and is never redeemed", () => {
    const vaultItd = computeItdReturn([inceptionPrice, nowPrice]);

    // $100 for 100 vTokens — NAV $1.00, exactly the inception price.
    const deposits = [
      {
        id: 'd1',
        stablecoinAmount: 100,
        vtokensReceived: 100,
        settledAtMs: inceptionPrice.timestamp,
      },
    ];
    const investorYield = computeInvestorYield(deposits, [], 1.365, nowTs);

    // No entry/exit timing left to explain a gap — the two formulas agree.
    expect(investorYield.totalReturnPercent).toBeCloseTo(vaultItd.value, 5);
  });
});
