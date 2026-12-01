import type { Meta, StoryObj } from '@storybook/react';
import { StatusBanner } from '@/components/ui/StatusBanner';

const meta: Meta<typeof StatusBanner> = {
  title: 'Atoms/StatusBanner',
  component: StatusBanner,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof StatusBanner>;

export const Warning: Story = {
  args: {
    variant: 'warning',
    title: 'Funds are not redeemable until Q3 2026',
    subtitle: 'All deposits locked during invite-only phase.',
  },
};

export const Error: Story = {
  args: {
    variant: 'error',
    title: 'Transaction failed',
    subtitle: 'Please try again or contact support.',
  },
};

export const Success: Story = {
  args: {
    variant: 'success',
    title: 'Deposit confirmed',
    subtitle: 'Your vTokens will appear shortly.',
  },
};

export const Info: Story = {
  args: {
    variant: 'info',
    title: 'Deposits are processed instantly. Redemptions may take up to 35 business days.',
  },
};
