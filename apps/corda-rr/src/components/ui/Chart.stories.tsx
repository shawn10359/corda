import type { Meta, StoryObj } from '@storybook/react';
import { Chart, type ChartProps } from '@/components/ui/Chart';

interface ChartStoryPoint {
  date: string;
  yieldPct: number;
  tvl: number;
  yield: number;
  deposit: number;
}

type StoryArgs = ChartProps<ChartStoryPoint>;

const meta = {
  title: 'Organisms/Chart',
  component: Chart as (props: StoryArgs) => JSX.Element,
  tags: ['autodocs'],
  parameters: { layout: 'padded' },
} satisfies Meta<StoryArgs>;

export default meta;
type Story = StoryObj<StoryArgs>;

const sample: ChartStoryPoint[] = [
  { date: 'Jan', yieldPct: 4.2, tvl: 12, yield: 1200, deposit: 10000 },
  { date: 'Feb', yieldPct: 4.5, tvl: 14, yield: 1450, deposit: 10500 },
  { date: 'Mar', yieldPct: 4.7, tvl: 16, yield: 1620, deposit: 11000 },
  { date: 'Apr', yieldPct: 5.1, tvl: 18, yield: 1840, deposit: 11200 },
  { date: 'May', yieldPct: 5.3, tvl: 20, yield: 2100, deposit: 11800 },
  { date: 'Jun', yieldPct: 5.6, tvl: 22, yield: 2320, deposit: 12300 },
  { date: 'Jul', yieldPct: 5.4, tvl: 23, yield: 2480, deposit: 12700 },
  { date: 'Aug', yieldPct: 5.8, tvl: 25, yield: 2710, deposit: 13100 },
];

export const Yield: Story = {
  args: {
    data: sample,
    dataKey: 'yieldPct',
    xKey: 'date',
    yAxisFormat: (v: number) => `${v}%`,
    yAxisWidth: 48,
    tooltipLabel: 'Supply yield p.a.',
    tooltipValueFormat: (v: number) => `${v}%`,
    gradientId: 'storyYieldFill',
  },
};

export const TVL: Story = {
  args: {
    data: sample,
    dataKey: 'tvl',
    xKey: 'date',
    yAxisFormat: (v: number) => `$${v}M`,
    yAxisWidth: 48,
    tooltipLabel: 'Total Value Locked',
    tooltipValueFormat: (v: number) => `$${v}M`,
    gradientId: 'storyTvlFill',
  },
};

export const YieldAmount: Story = {
  args: {
    data: sample,
    dataKey: 'yield',
    xKey: 'date',
    yAxisFormat: (v: number) => `$${v.toLocaleString()}`,
    tooltipLabel: 'Yield',
    tooltipValueFormat: (v: number) => `$${v.toLocaleString('en-US')}`,
    gradientId: 'storyYieldFill',
  },
};

export const Deposit: Story = {
  args: {
    data: sample,
    dataKey: 'deposit',
    xKey: 'date',
    yAxisFormat: (v: number) => `$${v.toLocaleString()}`,
    tooltipLabel: 'Deposit',
    tooltipValueFormat: (v: number) => `$${v.toLocaleString('en-US')}`,
    gradientId: 'storyDepositFill',
  },
};
