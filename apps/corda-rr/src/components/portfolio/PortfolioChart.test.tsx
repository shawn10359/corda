import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PortfolioChart } from '@/components/portfolio/PortfolioChart';
import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';
import type { InvestorPnlWindows } from '@/lib/indexer/pnl';

/** One post per business day — the shape `/api/investor-pnl` returns.
 *  `valueUsd` is offset far from `cumulativePnlUsd` (+1000) so a test that
 *  accidentally reads the wrong field fails loudly rather than passing by
 *  coincidence. */
const POINTS: PnlSeriesPoint[] = [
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

/** Pinned so the "now" edge — and every figure derived from it — is
 *  deterministic. */
const NOW = Date.parse('2026-08-26T14:00:00Z');

const unavailable = {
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
  last30Days: { ...unavailable },
  last365Days: { ...unavailable },
};

const pill = (label: string) => screen.getByRole('button', { name: label }) as HTMLButtonElement;

describe('PortfolioChart header', () => {
  it('shows the latest cumulative PnL, signed', () => {
    render(<PortfolioChart points={POINTS} nowMs={NOW} />);
    // 23rd point: 4 + 22 * 0.1.
    expect(screen.getByText('+$6.20')).toBeTruthy();
  });

  it('shows an em-dash rather than a zero when there is no series', () => {
    render(<PortfolioChart points={[]} nowMs={NOW} />);
    expect(screen.getByText('—')).toBeTruthy();
  });

  it('labels the chart as cumulative PnL across vaults', () => {
    render(<PortfolioChart points={POINTS} nowMs={NOW} />);
    expect(screen.getByText('Cumulative PnL · All vaults · 12M')).toBeTruthy();
  });
});

describe('PortfolioChart range pills', () => {
  it('offers exactly W, M and ALL', () => {
    render(<PortfolioChart points={POINTS} nowMs={NOW} />);

    expect(pill('W')).toBeTruthy();
    expect(pill('M')).toBeTruthy();
    // "ALL" is today the indexer's 365-day window — that is every day the
    // route serves. See `PnlChartRange`.
    expect(pill('ALL')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'D' })).toBeNull();
  });

  it('has no metric toggle — the headline is always PnL regardless of range', () => {
    // The plotted line itself is position value, not PnL (see
    // PortfolioChart's own module doc) — but that's a fixed choice, not
    // something a viewer picks, so there is still nothing to toggle.
    render(<PortfolioChart points={POINTS} nowMs={NOW} />);
    for (const label of ['Value', 'Yield', 'Deposit', 'PnL']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });
});

describe('PortfolioChart window badge', () => {
  it("uses the indexer's own window figure when one is available", () => {
    render(<PortfolioChart points={POINTS} windows={WINDOWS} nowMs={NOW} />);
    fireEvent.click(pill('W'));

    expect(screen.getByText('+$3.16 (5D)')).toBeTruthy();
  });

  it("falls back to the line's own delta when the window isn't available", () => {
    // last30Days is unavailable in the fixture, so M infers from the line:
    // last (6.20) − carried-in value at the 30-day cutoff (4.00) = 2.20.
    render(<PortfolioChart points={POINTS} windows={WINDOWS} nowMs={NOW} />);
    expect(screen.getByText('+$2.20 (1M)')).toBeTruthy();
  });

  it('switches figure and suffix with the range', () => {
    render(<PortfolioChart points={POINTS} windows={WINDOWS} nowMs={NOW} />);

    fireEvent.click(pill('ALL'));
    expect(screen.getByText('+$2.20 (ALL)')).toBeTruthy();

    fireEvent.click(pill('W'));
    expect(screen.getByText('+$3.16 (5D)')).toBeTruthy();
  });

  it('renders a negative window in the error tone, sign outside the symbol', () => {
    const losing = POINTS.map((p, i) => ({
      date: p.date,
      cumulativePnlUsd: 4 - i * 0.1,
      valueUsd: p.valueUsd,
    }));
    render(<PortfolioChart points={losing} nowMs={NOW} />);

    expect(screen.getByText('-$2.20 (1M)')).toBeTruthy();
  });

  it('hides the badge when there is nothing to compare', () => {
    render(<PortfolioChart points={[]} nowMs={NOW} />);
    expect(screen.queryByText(/\(1M\)/)).toBeNull();
  });
});

describe('PortfolioChart empty state', () => {
  it('says so instead of drawing an empty plot', () => {
    render(<PortfolioChart points={[]} nowMs={NOW} />);
    expect(screen.getByText('No PnL history yet')).toBeTruthy();
  });
});
