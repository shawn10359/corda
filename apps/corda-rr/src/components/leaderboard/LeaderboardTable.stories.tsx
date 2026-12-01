import type { Meta, StoryObj } from '@storybook/react';
import { LeaderboardTable } from '@/components/leaderboard/LeaderboardTable';

const meta: Meta<typeof LeaderboardTable> = {
  title: 'Leaderboard/LeaderboardTable',
  component: LeaderboardTable,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[840px] p-6 bg-surface-warm-white dark:bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    rows: [
      { rank: 1, address: '0x4z8a...18dr', points: 220000 },
      { rank: 2, address: '0x4z8a...18dr', points: 220000 },
      { rank: 3, address: '0x4z8a...18dr', points: 220000 },
      { rank: 4, address: '0x4z8a...18dr', points: 220000 },
      { rank: 5, address: '0x4z8a...18dr', points: 220000 },
      { rank: 6, address: '0x4z8a...18dr', points: 220000, isYou: true },
      { rank: 7, address: '0x4z8a...18dr', points: 220000 },
      { rank: 8, address: '0x4z8a...18dr', points: 220000 },
    ],
  },
};
