import { cn } from '@/lib/utils';
import { formatPercent } from '@/lib/format';
import type { PeriodReturn } from '@/lib/yield';

export interface CumulativeReturnTableProps {
  perf7d: PeriodReturn | null;
  perf30d: PeriodReturn | null;
  perfYtd: PeriodReturn | null;
  className?: string;
}

const COLUMNS: { key: '7d' | '30d' | 'ytd'; label: string }[] = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'ytd', label: 'Year-to-Date' },
];

/** Tone from the figure as displayed (2 decimals), so a sub-0.005% move
 *  that prints as "0.00%" stays neutral rather than red or green. */
function cellTone(value: number): string {
  const shown = Number(value.toFixed(2));
  if (shown > 0) return 'text-semantic-success dark:text-status-success';
  if (shown < 0) return 'text-semantic-error';
  return 'text-text-gray dark:text-text-secondary';
}

/** `null` means the period has no starting price update yet, or nothing
 *  later to measure to: "N/A", never a made-up 0.00%. */
function cellText(perf: PeriodReturn | null): string {
  return perf ? formatPercent(perf.value, { sign: true }) : 'N/A';
}

/** "16 Nov 2026" (UTC, as the price updates are dated). */
function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The first and last price updates behind a figure. */
function rangeText(perf: PeriodReturn): string {
  return `From ${formatDay(perf.fromMs)} through ${formatDay(perf.throughMs)}`;
}

/**
 * Single-row cumulative-return summary: 7-day, 30-day, and
 * year-to-date plain (non-annualised) returns, side by side, each with
 * the price updates it was measured between.
 */
export function CumulativeReturnTable({ perf7d, perf30d, perfYtd, className }: CumulativeReturnTableProps) {
  const values = { '7d': perf7d, '30d': perf30d, ytd: perfYtd };

  return (
    <div className={cn('rounded-md overflow-hidden border border-border-med bg-white', 'dark:border-lines-base dark:bg-surface-primary-panel', className)}>
      <div className='overflow-x-auto'>
        <table className='w-full min-w-[560px] border-collapse'>
          <thead>
            <tr className='bg-text-charcoal dark:bg-surface-table-header'>
              {COLUMNS.map(({ key, label }) => (
                <th key={key} className='px-4 py-3 text-left font-display text-label-sm text-white whitespace-nowrap'>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {COLUMNS.map(({ key }) => (
                <td
                  key={key}
                  className={cn(
                    'px-4 py-3 text-left font-display font-medium text-label-md whitespace-nowrap',
                    values[key] ? cellTone(values[key]!.value) : 'text-text-gray dark:text-text-secondary'
                  )}
                >
                  <span className='block'>{cellText(values[key])}</span>
                  {values[key] ? (
                    <span className='block mt-1 font-normal text-label-sm text-text-gray dark:text-text-secondary'>{rangeText(values[key]!)}</span>
                  ) : null}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
