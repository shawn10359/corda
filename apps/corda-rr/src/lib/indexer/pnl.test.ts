import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchInvestorPnlDaily, type InvestorPnlDailyPoint, type InvestorPnlWindows, pnlBetween, sliceToWindow } from '@/lib/indexer/pnl';

const ORIGINAL_URL = process.env.INDEXER_URL;
const INVESTOR = 'investor-pubkey';
const MINT = 'vault-mint-pubkey';

afterEach(() => {
  if (ORIGINAL_URL === undefined) delete process.env.INDEXER_URL;
  else process.env.INDEXER_URL = ORIGINAL_URL;
  vi.unstubAllGlobals();
});

function windowSummaryDto(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    available: true,
    start_date: '2026-01-01',
    end_date: '2026-01-10',
    start_value_usdc_raw: 1_000_000_000,
    end_value_usdc_raw: 1_090_000_000,
    deposits_settled_usdc_raw: 0,
    redemptions_settled_usdc_raw: 0,
    pnl_usdc_raw: 90_000_000,
    ...overrides,
  };
}

const UNAVAILABLE_WINDOW_DTO = {
  available: false,
  start_date: null,
  end_date: null,
  start_value_usdc_raw: null,
  end_value_usdc_raw: null,
  deposits_settled_usdc_raw: null,
  redemptions_settled_usdc_raw: null,
  pnl_usdc_raw: null,
};

function windowsDto(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    last_5_business_days: windowSummaryDto(),
    last_30_days: windowSummaryDto(),
    last_365_days: windowSummaryDto(),
    ...overrides,
  };
}

function dailySeriesDto(points: Array<Partial<Record<string, unknown>>>, windows = windowsDto()) {
  return {
    investor: INVESTOR,
    mint: MINT,
    window: 'last_365_calendar_days',
    windows,
    points: points.map((overrides) => ({
      date: '2026-01-01',
      value_usdc_raw: 1_000_000_000,
      cumulative_deposits_settled_usdc_raw: 0,
      cumulative_redemptions_settled_usdc_raw: 0,
      ...overrides,
    })),
  };
}

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('/api/investor/pnl/daily');
      expect(String(input)).toContain('window=last-365-days');
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      };
    })
  );
}

function point(overrides: Partial<InvestorPnlDailyPoint>): InvestorPnlDailyPoint {
  return {
    date: '2026-01-01',
    valueUsd: 1000,
    cumulativeDepositsSettledUsd: 0,
    cumulativeRedemptionsSettledUsd: 0,
    ...overrides,
  };
}

describe('fetchInvestorPnlDaily', () => {
  it('fetches the daily points and converts atomic units to UI USDC', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockFetch(
      200,
      dailySeriesDto([
        { date: '2026-01-01', value_usdc_raw: 1_000_000_000 },
        {
          date: '2026-01-02',
          value_usdc_raw: 1_010_000_000,
          cumulative_deposits_settled_usdc_raw: 5_000_000,
          cumulative_redemptions_settled_usdc_raw: 2_000_000,
        },
      ])
    );

    const result = await fetchInvestorPnlDaily(INVESTOR, MINT);

    expect(result?.points).toEqual([
      { date: '2026-01-01', valueUsd: 1000, cumulativeDepositsSettledUsd: 0, cumulativeRedemptionsSettledUsd: 0 },
      { date: '2026-01-02', valueUsd: 1010, cumulativeDepositsSettledUsd: 5, cumulativeRedemptionsSettledUsd: 2 },
    ]);
  });

  it("passes the indexer's own window summaries through, converting atomic units to UI USDC", async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockFetch(
      200,
      dailySeriesDto(
        [{ date: '2026-01-01' }, { date: '2026-01-02' }],
        windowsDto({
          last_5_business_days: windowSummaryDto({
            start_date: '2026-01-01',
            end_date: '2026-01-02',
            start_value_usdc_raw: 1_000_000_000,
            end_value_usdc_raw: 1_010_000_000,
            deposits_settled_usdc_raw: 5_000_000,
            redemptions_settled_usdc_raw: 2_000_000,
            pnl_usdc_raw: 7_000_000,
          }),
        })
      )
    );

    const result = await fetchInvestorPnlDaily(INVESTOR, MINT);

    // No date/window math happens client-side any more — this is a straight unit conversion
    // of exactly what the indexer reported (see pnl.ts's module doc for why).
    expect(result?.windows.last5BusinessDays).toEqual({
      available: true,
      startDate: '2026-01-01',
      endDate: '2026-01-02',
      startValueUsd: 1000,
      endValueUsd: 1010,
      depositsSettledUsd: 5,
      redemptionsSettledUsd: 2,
      pnlUsd: 7,
    });
  });

  it('maps an unavailable window to an all-null result', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockFetch(200, dailySeriesDto([{ date: '2026-01-01' }], windowsDto({ last_5_business_days: UNAVAILABLE_WINDOW_DTO })));

    const result = await fetchInvestorPnlDaily(INVESTOR, MINT);

    expect(result?.windows.last5BusinessDays).toEqual({
      available: false,
      startDate: null,
      endDate: null,
      startValueUsd: null,
      endValueUsd: null,
      depositsSettledUsd: null,
      redemptionsSettledUsd: null,
      pnlUsd: null,
    });
  });

  it('returns null on a 404 (fewer than two daily snapshots)', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockFetch(404, { error: 'not enough pnl history for this investor/mint' });

    expect(await fetchInvestorPnlDaily(INVESTOR, MINT)).toBeNull();
  });

  it('returns null on a hard failure (non-OK, non-404)', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    mockFetch(500, { error: 'boom' });

    expect(await fetchInvestorPnlDaily(INVESTOR, MINT)).toBeNull();
  });

  it('returns null when the indexer is unreachable', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      })
    );

    expect(await fetchInvestorPnlDaily(INVESTOR, MINT)).toBeNull();
  });

  it('returns null when the indexer URL is unset', async () => {
    delete process.env.INDEXER_URL;
    expect(await fetchInvestorPnlDaily(INVESTOR, MINT)).toBeNull();
  });

  it('returns null when investor or mint is empty', async () => {
    process.env.INDEXER_URL = 'http://indexer.test';
    expect(await fetchInvestorPnlDaily('', MINT)).toBeNull();
    expect(await fetchInvestorPnlDaily(INVESTOR, '')).toBeNull();
  });
});

describe('pnlBetween', () => {
  it('combines value movement with settled cash flows in between', () => {
    const start = point({ valueUsd: 1000, cumulativeDepositsSettledUsd: 10, cumulativeRedemptionsSettledUsd: 5 });
    const end = point({ valueUsd: 1050, cumulativeDepositsSettledUsd: 40, cumulativeRedemptionsSettledUsd: 15 });

    // (1050 - 1000) + (15 - 5) - (40 - 10) = 50 + 10 - 30 = 30
    expect(pnlBetween(start, end)).toBe(30);
  });
});

// Ten consecutive daily points, value rising by 10 USD/day — matches the windows fixture below.
function tenDayHistory(): InvestorPnlDailyPoint[] {
  return Array.from({ length: 10 }, (_, i) => point({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, valueUsd: 1000 + i * 10 }));
}

function windowResult(overrides: Partial<InvestorPnlWindows['last5BusinessDays']>) {
  return {
    available: true,
    startDate: null,
    endDate: '2026-01-10',
    startValueUsd: null,
    endValueUsd: 1090,
    depositsSettledUsd: 0,
    redemptionsSettledUsd: 0,
    pnlUsd: null,
    ...overrides,
  };
}

// sliceToWindow no longer recomputes a window's boundary — it just looks up the point matching
// `windows`' own reported startDate (see pnl.ts's module doc for why that duplication went away).
describe('sliceToWindow', () => {
  const windows: InvestorPnlWindows = {
    last5BusinessDays: windowResult({ startDate: '2026-01-05', pnlUsd: 50 }),
    last30Days: windowResult({ startDate: '2026-01-01', pnlUsd: 90 }),
    last365Days: windowResult({ startDate: '2026-01-01', pnlUsd: 90 }),
  };

  it("slices to the point matching the window's own reported startDate", () => {
    const sliced = sliceToWindow(tenDayHistory(), windows, 'last-5-business-days');
    expect(sliced.map((p) => p.date)).toEqual(['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10']);
  });

  it('last-30-days / last-365-days slice from their own reported startDate too', () => {
    expect(sliceToWindow(tenDayHistory(), windows, 'last-30-days')).toHaveLength(10);
    expect(sliceToWindow(tenDayHistory(), windows, 'last-365-days')).toHaveLength(10);
  });

  it('falls back to just the last point when the window is unavailable', () => {
    const unavailable: InvestorPnlWindows = {
      ...windows,
      last5BusinessDays: { ...windows.last5BusinessDays, available: false, startDate: null },
    };
    const sliced = sliceToWindow(tenDayHistory(), unavailable, 'last-5-business-days');
    expect(sliced.map((p) => p.date)).toEqual(['2026-01-10']);
  });

  it("falls back to the whole list when the reported startDate isn't found in points", () => {
    const mismatched: InvestorPnlWindows = {
      ...windows,
      last5BusinessDays: { ...windows.last5BusinessDays, startDate: '1999-01-01' },
    };
    expect(sliceToWindow(tenDayHistory(), mismatched, 'last-5-business-days')).toHaveLength(10);
  });
});
