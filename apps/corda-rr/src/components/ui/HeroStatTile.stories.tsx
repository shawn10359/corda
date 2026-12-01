import type { Meta, StoryObj } from '@storybook/react';
import { HeroStatTile } from '@/components/ui/HeroStatTile';
import { Sparkline } from '@/components/ui/Sparkline';

const meta: Meta<typeof HeroStatTile> = {
  title: 'UI/HeroStatTile',
  component: HeroStatTile,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[320px] p-6 bg-surface-warm-white dark:bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

const data = [10, 22, 15, 30, 28, 35, 42, 38, 45, 50, 48, 55];

export const TVL: Story = {
  args: {
    label: 'Total TVL',
    value: '$13.8M',
    chart: <Sparkline data={data} />,
  },
};

export const YourPosition: Story = {
  args: {
    label: 'Your Position',
    value: '220,150',
    unit: 'pts',
    layout: 'stack',
    subtitle: (
      <span className='inline-flex items-center gap-1.5'>
        <span className='w-1.5 h-1.5 rounded-full bg-status-success' />
        Will retain
      </span>
    ),
    footer: (
      <a href='#' className='font-display text-label-sm text-white/90 underline'>
        View your Profile →
      </a>
    ),
  },
};
