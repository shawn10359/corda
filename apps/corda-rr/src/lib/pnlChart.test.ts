import { describe, expect, it } from 'vitest';
import { buildWindow, latestPnl, windowDelta } from '@/lib/pnlChart';
import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';
import type { InvestorPnlWindows } from '@/lib/indexer/pnl';

const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** One post per business day, 27 Jul – 26 Aug 2026 — the shape
 *  `/api/investor-pnl` returns today. Weekends are absent, not zeroed.
 *  `valueUsd` is deliberately offset far from `cumulativePnlUsd` (+1000)
 *  so a test that accidentally reads the wrong field fails loudly rather
 *  than passing by coincidence. */
const SERIES: PnlSeriesPoint[] = [
  '2026-07-27',
  '2026-07-28',
  '2026-07-29',
  '2026-07-30',
  '2026-07-31',
  '2026-08-03',
  '2026-08-04',
  '2026-08-05',
  '2026-08-06',
  '2026-08-07',
  '2026-08-10',
  '2026-08-11',
  '2026-08-12',
  '2026-08-13',
  '2026-08-14',
  '2026-08-17',
  '2026-08-18',
  '2026-08-19',
  '2026-08-20',
  '2026-08-21',
  '2026-08-24',
  '2026-08-25',
  '2026-08-26',
].map((date, i) => ({ date, cumulativePnlUsd: 4 + i * 0.1, valueUsd: 1000 + i * 0.1 }));

/** Mid-morning on the last posted day. */
const NOW = Date.parse('2026-08-26T14:00:00Z');

const valueOn = (date: string) => SERIES.find((p) => p.date === date)!.cumulativePnlUsd;

const positionValueOn = (date: string) => SERIES.find((p) => p.date === date)!.valueUsd;

const emptyWindow = {
  available: false,
  startDate: null,
  endDate: null,
  startValueUsd: null,
  endValueUsd: null,
  depositsSettledUsd: null,
  redemptionsSettledUsd: null,
  pnlUsd: null,
};

const WINDOWS: InvestorPnlWindows = {
  last5BusinessDays: {
    available: true,
    startDate: '2026-08-19',
    endDate: '2026-08-26',
    startValueUsd: 100,
    endValueUsd: 103.16,
    depositsSettledUsd: 0,
    redemptionsSettledUsd: 0,
    pnlUsd: 3.16,
  },
  last30Days: { ...emptyWindow },
  last365Days: { ...emptyWindow },
};

describe('buildWindow — carry-in at the window edge', () => {
  it('restates the last post before the cutoff at the cutoff itself', () => {
    const { rows, domain } = buildWindow(SERIES, 'W', NOW);
    const cutoff = NOW - 7 * 86_400_000;

    expect(rows[0]).toEqual({
      t: cutoff,
      v: valueOn('2026-08-19'),
      kind: 'edge',
    });
    // Line starts flush with the left axis rather than mid-plot.
    expect(domain[0]).toBe(cutoff);
  });

  it('has no carry-in row when the series starts inside the window', () => {
    const { rows } = buildWindow(SERIES, 'Y', NOW);
    expect(rows[0]).toEqual({
      t: at('2026-07-27'),
      v: valueOn('2026-07-27'),
      kind: 'post',
    });
    expect(rows.filter((r) => r.kind === 'edge')).toHaveLength(0);
  });
});

describe('buildWindow — terminus at now', () => {
  it('carries the last posted value forward to the right edge', () => {
    const { rows, domain } = buildWindow(SERIES, 'M', NOW);
    const last = rows[rows.length - 1];

    expect(last).toEqual({ t: NOW, v: valueOn('2026-08-26'), kind: 'now' });
    expect(domain[1]).toBe(NOW);
    // No PnL was invented — the terminus repeats the last real post.
    expect(last.v).toBe(rows[rows.length - 2].v);
  });
});

describe('buildWindow — no-post bands', () => {
  it('shades a weekend as one band spanning both days', () => {
    const { bands } = buildWindow(SERIES, 'W', NOW);
    // Fri 21 Aug → Mon 24 Aug leaves Sat 22 and Sun 23 unposted.
    expect(bands).toContainEqual({
      start: at('2026-08-22'),
      end: at('2026-08-24'),
    });
  });

  it('shades a mid-week holiday the same way, with no calendar lookup', () => {
    const withHoliday = SERIES.filter((p) => p.date !== '2026-08-12');
    const { bands } = buildWindow(withHoliday, 'Y', NOW);

    expect(bands).toContainEqual({
      start: at('2026-08-12'),
      end: at('2026-08-13'),
    });
  });

  it('shades the gap between the carried-in post and the first in-window post', () => {
    // Cutoff falls on Sun 23 Aug: the carried post is Fri 21 Aug, the
    // first in-window post is Mon 24 Aug, so the rest of Sunday is dead.
    const now = Date.parse('2026-08-30T12:00:00Z');
    const { bands, domain } = buildWindow(SERIES, 'W', now);

    expect(bands[0].start).toBe(domain[0]);
    expect(bands[0].end).toBe(at('2026-08-24'));
  });

  it("shades a stale tail so a lagging series doesn't read as flat", () => {
    const stale = SERIES.filter((p) => p.date <= '2026-08-21');
    const now = Date.parse('2026-08-26T14:00:00Z');
    const { bands } = buildWindow(stale, 'M', now);

    expect(bands[bands.length - 1]).toEqual({
      start: at('2026-08-22'),
      end: now,
    });
  });

  it('emits no band between consecutive business days', () => {
    const { bands } = buildWindow(SERIES, 'Y', NOW);
    // Mon–Fri runs are contiguous, so every band must start on a Saturday.
    for (const band of bands) {
      expect(new Date(band.start).getUTCDay()).toBe(6);
    }
  });
});

describe('buildWindow — ticks', () => {
  it('ticks weekly and always ends at now', () => {
    const { ticks, domain } = buildWindow(SERIES, 'M', NOW);

    expect(ticks[ticks.length - 1]).toBe(NOW);
    expect(ticks[0]).toBe(domain[0]);
    for (let i = 1; i < ticks.length - 1; i++) {
      expect(ticks[i] - ticks[i - 1]).toBe(7 * 86_400_000);
    }
  });

  it('drops a stride tick that would collide with the Now label', () => {
    const { ticks } = buildWindow(SERIES, 'M', NOW);
    const penultimate = ticks[ticks.length - 2];
    expect(NOW - penultimate).toBeGreaterThanOrEqual(4 * 86_400_000);
  });
});

describe('buildWindow — empty series', () => {
  it('returns no rows but still a usable axis', () => {
    const { rows, bands, domain, ticks } = buildWindow([], 'M', NOW);

    expect(rows).toEqual([]);
    expect(bands).toEqual([]);
    expect(domain[1]).toBe(NOW);
    expect(ticks[ticks.length - 1]).toBe(NOW);
  });
});

describe('buildWindow — valueOf accessor', () => {
  it('defaults to cumulative PnL when no accessor is given', () => {
    const { rows } = buildWindow(SERIES, 'Y', NOW);
    expect(rows[0].v).toBe(valueOn('2026-07-27'));
  });

  it('plots position value instead when given (p) => p.valueUsd', () => {
    const { rows } = buildWindow(SERIES, 'Y', NOW, null, (p) => p.valueUsd);
    expect(rows[0].v).toBe(positionValueOn('2026-07-27'));
    expect(rows[rows.length - 1].v).toBe(positionValueOn('2026-08-26'));
  });

  it('builds the Y axis from whichever series was plotted, not always PnL', () => {
    const pnlWindow = buildWindow(SERIES, 'Y', NOW);
    const valueWindow = buildWindow(SERIES, 'Y', NOW, null, (p) => p.valueUsd);
    // valueUsd (~1000-1002) and cumulativePnlUsd (~4-6) are worlds apart,
    // so the two axes must land in completely different ranges.
    expect(valueWindow.yAxis.domain[0]).toBeGreaterThan(pnlWindow.yAxis.domain[1]);
  });

  it('does not change windowing, banding or carry-in — only which number is plotted', () => {
    const pnlWindow = buildWindow(SERIES, 'W', NOW);
    const valueWindow = buildWindow(SERIES, 'W', NOW, null, (p) => p.valueUsd);
    expect(valueWindow.domain).toEqual(pnlWindow.domain);
    expect(valueWindow.bands).toEqual(pnlWindow.bands);
    expect(valueWindow.rows.map((r) => r.t)).toEqual(pnlWindow.rows.map((r) => r.t));
    expect(valueWindow.rows.map((r) => r.kind)).toEqual(pnlWindow.rows.map((r) => r.kind));
  });
});

describe('windowDelta', () => {
  it("prefers the indexer's window over a delta inferred from the line", () => {
    // The line's own W delta is 0.7; the indexer's accounts for settled
    // flows, so its 3.16 must win.
    expect(windowDelta(SERIES, 'W', WINDOWS, NOW)).toBe(3.16);
  });

  it('falls back to last − first when that window is unavailable', () => {
    // last30Days is `available: false` in the fixture.
    const delta = windowDelta(SERIES, 'M', WINDOWS, NOW);
    const { rows } = buildWindow(SERIES, 'M', NOW);
    expect(delta).toBeCloseTo(rows[rows.length - 1].v - rows[0].v, 10);
  });

  it('falls back for Y, which has no window of its own', () => {
    const delta = windowDelta(SERIES, 'Y', WINDOWS, NOW);
    expect(delta).toBeCloseTo(valueOn('2026-08-26') - valueOn('2026-07-27'), 10);
  });

  it('is null when there is nothing to compare', () => {
    expect(windowDelta([], 'M', null, NOW)).toBeNull();
  });

  it('always reads PnL, even though buildWindow can plot value — there is no valueOf to pass', () => {
    // windowDelta's fallback path calls buildWindow with no 5th argument,
    // so it must land on the same PnL default buildWindow itself uses.
    expect(windowDelta(SERIES, 'Y', null, NOW)).toBeCloseTo(valueOn('2026-08-26') - valueOn('2026-07-27'), 10);
  });
});

describe("buildWindow — a new investor's window starts at zero", () => {
  /** First-ever snapshot on the last posted day: $1000 in, worth $1000.40 at the NAV strike. */
  const FIRST_DAY: PnlSeriesPoint[] = [{ date: '2026-08-26', cumulativePnlUsd: 0.4, valueUsd: 1000.4 }];
  /** The indexer clamps every window to that one snapshot, so none is available. */
  const NO_WINDOWS: InvestorPnlWindows = {
    last5BusinessDays: { ...emptyWindow },
    last30Days: { ...emptyWindow },
    last365Days: { ...emptyWindow },
  };

  it('draws the whole month at zero, then steps up on the first post', () => {
    const { rows, domain } = buildWindow(FIRST_DAY, 'M', NOW, NO_WINDOWS, (p) => p.valueUsd);
    const cutoff = NOW - 30 * 86_400_000;

    expect(domain[0]).toBe(cutoff);
    expect(rows).toEqual([
      { t: cutoff, v: 0, kind: 'edge' },
      { t: at('2026-08-26'), v: 1000.4, kind: 'post' },
      { t: NOW, v: 1000.4, kind: 'now' },
    ]);
  });

  it('does not shade the pre-inception stretch as missing NAV posts', () => {
    const { bands } = buildWindow(FIRST_DAY, 'M', NOW, NO_WINDOWS);
    expect(bands).toEqual([]);
  });

  it('widens a window the indexer clamped to the first snapshot back to the full range', () => {
    // Two snapshots: the indexer's 30-day window can only reach back to the first one.
    const twoDays: PnlSeriesPoint[] = [
      { date: '2026-08-25', cumulativePnlUsd: 0.4, valueUsd: 1000.4 },
      { date: '2026-08-26', cumulativePnlUsd: 0.9, valueUsd: 1000.9 },
    ];
    const clamped: InvestorPnlWindows = {
      ...NO_WINDOWS,
      last30Days: {
        available: true,
        startDate: '2026-08-25',
        endDate: '2026-08-26',
        startValueUsd: 1000.4,
        endValueUsd: 1000.9,
        depositsSettledUsd: 0,
        redemptionsSettledUsd: 0,
        pnlUsd: 0.5,
      },
    };

    const { rows, domain } = buildWindow(twoDays, 'M', NOW, clamped);
    expect(domain[0]).toBe(NOW - 30 * 86_400_000);
    expect(rows[0]).toEqual({ t: NOW - 30 * 86_400_000, v: 0, kind: 'edge' });

    // The badge covers day one too, so it matches the headline rather
    // than the indexer's clamped 0.5.
    expect(windowDelta(twoDays, 'M', clamped, NOW)).toBeCloseTo(0.9, 10);
    expect(latestPnl(twoDays)).toBeCloseTo(0.9, 10);
  });

  it("badges the first day's PnL for W and M", () => {
    expect(windowDelta(FIRST_DAY, 'W', NO_WINDOWS, NOW)).toBeCloseTo(0.4, 10);
    expect(windowDelta(FIRST_DAY, 'M', NO_WINDOWS, NOW)).toBeCloseTo(0.4, 10);
  });

  it('still starts Y at the first post', () => {
    const { rows, domain } = buildWindow(FIRST_DAY, 'Y', NOW, NO_WINDOWS);
    expect(domain[0]).toBe(at('2026-08-26'));
    expect(rows.map((r) => r.kind)).toEqual(['post', 'now']);
  });
});

describe('latestPnl', () => {
  it('returns the most recent cumulative value regardless of range', () => {
    expect(latestPnl(SERIES)).toBe(valueOn('2026-08-26'));
  });

  it('is null for an empty series', () => {
    expect(latestPnl([])).toBeNull();
  });
});

describe('buildWindow — window start comes from the indexer', () => {
  it("anchors the plot to the indexer's startDate, not a calendar lookback", () => {
    // The indexer's 5-business-day window opens on 19 Aug. A 7-calendar-day
    // lookback from NOW would open on the 19th too — but at 14:00, not at
    // midnight — so the two are distinguishable.
    const { domain } = buildWindow(SERIES, 'W', NOW, WINDOWS);
    expect(domain[0]).toBe(at('2026-08-19'));
    expect(domain[0]).not.toBe(NOW - 7 * 86_400_000);
  });

  it('puts the drawn span and the badge on the same period', () => {
    const { rows } = buildWindow(SERIES, 'W', NOW, WINDOWS);
    const posts = rows.filter((r) => r.kind === 'post');
    // 19–26 Aug inclusive, business days only: exactly the five days the
    // badge's 5-business-day figure covers.
    expect(posts).toHaveLength(6);
    expect(posts[0].t).toBe(at('2026-08-19'));
    expect(posts[posts.length - 1].t).toBe(at('2026-08-26'));
  });

  it('falls back to the calendar lookback when the window is unavailable', () => {
    const { domain } = buildWindow(SERIES, 'M', NOW, WINDOWS);
    // last30Days is `available: false` in WINDOWS.
    expect(domain[0]).toBe(NOW - 30 * 86_400_000);
  });

  it('falls back when no windows are supplied at all', () => {
    expect(buildWindow(SERIES, 'W', NOW).domain[0]).toBe(NOW - 7 * 86_400_000);
    expect(buildWindow(SERIES, 'W', NOW, null).domain[0]).toBe(NOW - 7 * 86_400_000);
  });

  it('still starts Y at the first post — the indexer has no all-time window', () => {
    expect(buildWindow(SERIES, 'Y', NOW, WINDOWS).domain[0]).toBe(at('2026-07-27'));
  });
});
