import type { Meta, StoryObj } from '@storybook/react';
import { StepLineChart } from '@/components/ui/StepLineChart';
import { buildWindow } from '@/lib/pnlChart';
import { formatUsdcBalance, formatSignedUsdcBalance } from '@/lib/format';
import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';

const meta: Meta<typeof StepLineChart> = {
  title: 'Atoms/StepLineChart',
  component: StepLineChart,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className='bg-surface-primary-panel' style={{ width: 900, padding: 24 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof StepLineChart>;

const NOW = Date.parse('2026-08-26T14:00:00Z');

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
].map((date, i) => ({ date, cumulativePnlUsd: 4.13 + i * 0.15, valueUsd: 1000 + i * 0.15 }));

/** The primitive on its own, fed straight from `buildWindow` — the only
 *  supported way to build its props. */
export const Month: Story = {
  args: {
    ...buildWindow(POINTS, 'M', NOW),
    nowMs: NOW,
    yFormat: formatUsdcBalance,
    tooltipValueFormat: formatSignedUsdcBalance,
  },
};

/** A one-week window, where the carried-in edge row does most of the work
 *  — without it the line would start at the first post inside the window
 *  rather than at the left axis. */
export const Week: Story = {
  args: {
    ...buildWindow(POINTS, 'W', NOW),
    nowMs: NOW,
    yFormat: formatUsdcBalance,
    tooltipValueFormat: formatSignedUsdcBalance,
  },
};
