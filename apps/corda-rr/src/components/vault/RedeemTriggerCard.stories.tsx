import type { Meta, StoryObj } from '@storybook/react';
import { RedeemTriggerCard } from '@/components/vault/RedeemTriggerCard';

const meta: Meta<typeof RedeemTriggerCard> = {
  title: 'Organisms/Vault/RedeemTriggerCard',
  component: RedeemTriggerCard,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 400, padding: 20, background: '#F5F0EB' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    amount: '$25,000',
    onRedeem: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof RedeemTriggerCard>;

export const Default: Story = {};

export const SmallPosition: Story = {
  args: { amount: '$1,250' },
};

export const LargePosition: Story = {
  args: { amount: '$1,250,000' },
};
