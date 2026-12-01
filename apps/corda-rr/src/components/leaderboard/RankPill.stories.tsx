import type { Meta, StoryObj } from '@storybook/react';
import { RankPill } from '@/components/leaderboard/RankPill';

const meta: Meta<typeof RankPill> = {
  title: 'Leaderboard/RankPill',
  component: RankPill,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='p-8 bg-white dark:bg-surface-primary-panel'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const All: Story = {
  render: () => (
    <div className='flex items-center gap-3'>
      <RankPill rank={1} />
      <RankPill rank={2} />
      <RankPill rank={3} />
      <RankPill rank={4} />
      <RankPill rank={42} />
    </div>
  ),
};
