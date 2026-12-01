import type { Meta, StoryObj } from '@storybook/react';
import { AmountHeaderCard } from '@/components/vault/transaction-flow/AmountHeaderCard';

const meta: Meta<typeof AmountHeaderCard> = {
  title: 'Molecules/AmountHeaderCard',
  component: AmountHeaderCard,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 460, padding: 20 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof AmountHeaderCard>;

export const DepositVariant: Story = {
  name: 'Deposit (flat)',
  args: {
    label: 'Deposit Amount',
    amount: '10,043.23',
    receiveText: 'You receive ≈ 9,308.83 vTokens',
    flat: true,
    tokenIcon: <img src='/icons/usdc.png' alt='USDC' width={28} height={28} />,
  },
};

export const RedemptionVariant: Story = {
  name: 'Redemption (warm-white card)',
  args: {
    label: 'Redemption Amount',
    amount: '10,043.23',
    receiveText: 'You receive ≈ 9,308.83 USDC',
    flat: false,
    tokenIcon: <span className='w-7 h-7 rounded-full bg-brand-orange inline-block' />,
  },
};
