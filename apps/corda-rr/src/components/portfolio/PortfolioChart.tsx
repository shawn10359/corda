import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { StepLineChart } from '@/components/ui/StepLineChart';
import { TogglePills, type TogglePillOption } from '@/components/ui/TogglePills';
import { formatUsdcBalance, formatSignedUsdcBalance, isUsdcLoss } from '@/lib/format';
import { buildWindow, latestPnl, windowDelta, type PnlChartRange } from '@/lib/pnlChart';
import type { InvestorPnlWindows } from '@/lib/indexer/pnl';
import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';

/* ══════════════════════════════════════════════════════════════
   PortfolioChart
   ------------------------------------------------------------
   The line plots position VALUE over time (what the investor's
   holdings are worth — same shape as a Robinhood/Coinbase balance
   chart), while the headline above it stays cumulative PROFIT in
   nominal $ — deliberately two different numbers off the one series:
   a value chart makes "why is this smaller than my balance" the kind
   of question that can't come up, since the chart and the balance
   agree; the headline still answers "how much have I actually made,"
   which a value line alone can't (a rising value after a fresh
   deposit isn't profit). See `src/lib/pnlChart.ts`'s `PnlValueAccessor`
   for how the two share the same windowing/banding/carry-in logic.

   The vault strikes NAV once per business day, so this is a step
   function, not a curve — see `src/components/ui/StepLineChart.tsx`
   for why that shape is drawn the way it is, and `src/lib/pnlChart.ts`
   for the windowing rules (carry-in at the window edge, flat tail to
   "now", shaded no-post bands).
   ═══════════════════════════════════════════════════════════════ */

export type { PnlChartRange as PortfolioChartRange };

const RANGE_OPTIONS: readonly { label: string; value: PnlChartRange }[] = [
  { label: 'W', value: 'W' },
  { label: 'M', value: 'M' },
  { label: 'ALL', value: 'Y' },
];

/** Badge suffix per range. `W` says "5D" rather than "7D" because the
 *  figure behind it is the indexer's five-BUSINESS-day window. */
const RANGE_BADGE_LABEL: Record<PnlChartRange, string> = {
  W: '5D',
  M: '1M',
  Y: 'ALL',
};

export interface PortfolioChartProps {
  /** Day-by-day cumulative PnL + position value from `/api/investor-pnl`,
   *  ascending. */
  points: PnlSeriesPoint[];
  /** Windowed PnL summaries from the same endpoint. Preferred over a
   *  delta inferred from the line — see `windowDelta`. */
  windows?: InvestorPnlWindows | null;
  /** Injectable clock. The chart's right edge is always "now", so tests
   *  and stories need to pin it; production leaves it undefined. */
  nowMs?: number;
  className?: string;
}

export function PortfolioChart({ points, windows = null, nowMs, className }: PortfolioChartProps) {
  const [range, setRange] = useState<PnlChartRange>('M');

  // Pin the clock for this render pass so the axis domain, the bands and
  // the terminus all agree; re-reading Date.now() per derivation could
  // land them on different milliseconds.
  const now = useMemo(() => nowMs ?? Date.now(), [nowMs]);

  // The plotted line reads `valueUsd` — position value, not netted
  // against cost — while the headline and window badge below stay PnL
  // (see the module doc above and `windowDelta`'s own comment on why
  // that one has no value/PnL choice at all).
  const window = useMemo(() => buildWindow(points, range, now, windows, (p) => p.valueUsd), [points, range, now, windows]);
  const headline = latestPnl(points);
  const delta = windowDelta(points, range, windows, now);

  const rangeOptions: TogglePillOption[] = RANGE_OPTIONS.map((opt) => ({
    label: opt.label,
    value: opt.value,
  }));

  const deltaPositive = !isUsdcLoss(delta ?? 0);

  return (
    <div className={cn('bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base rounded-xl p-6', className)}>
      {/* Header — label + headline + window delta left, range pills right */}
      <div className='flex items-start justify-between gap-4 mb-6 flex-wrap'>
        <div className='flex flex-col gap-2'>
          {/* "All vaults" is accurate today: api.investor-pnl.ts resolves
              the single deployed vault's vToken mint server-side. Revisit
              this label when a second vault ships.

              "12M" is not decoration: the headline is the last point of a
              series the route caps at the indexer's largest window, 365
              days. Calling it all-time would over-claim for an investor
              who has held longer than that. */}
          <span className='font-display text-label-sm uppercase tracking-[0.08em] text-text-light-gray dark:text-text-tertiary'>
            Cumulative PnL · All vaults · 12M
          </span>
          <div className='flex items-center gap-3'>
            <span className='font-display font-medium text-stat-lg leading-none text-text-black dark:text-text-primary'>
              {headline === null ? '—' : formatSignedUsdcBalance(headline)}
            </span>
            {delta !== null && (
              <span
                className={cn(
                  'inline-flex items-center font-display font-medium text-label-sm px-2 py-0.5 rounded-round',
                  deltaPositive ? 'bg-brand-orange/10 text-brand-orange' : 'bg-semantic-error/10 text-semantic-error'
                )}
              >
                {`${formatSignedUsdcBalance(delta)} (${RANGE_BADGE_LABEL[range]})`}
              </span>
            )}
          </div>
        </div>
        <TogglePills options={rangeOptions} value={range} onChange={(v) => setRange(v as PnlChartRange)} size='sm' />
      </div>

      {window.rows.length === 0 ? (
        <div className='flex items-center justify-center font-display text-body-sm text-text-light-gray dark:text-text-tertiary' style={{ height: 280 }}>
          No PnL history yet
        </div>
      ) : (
        <StepLineChart
          rows={window.rows}
          domain={window.domain}
          ticks={window.ticks}
          nowMs={now}
          bands={window.bands}
          yAxis={window.yAxis}
          yFormat={formatUsdcBalance}
          tooltipValueFormat={formatUsdcBalance}
        />
      )}
    </div>
  );
}
