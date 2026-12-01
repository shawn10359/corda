import type { Meta, StoryObj } from '@storybook/react';
import { TransactionRow, VaultTransactionRow } from '@/components/vault/TransactionRow';

const meta: Meta<typeof TransactionRow> = {
  title: 'Molecules/TransactionRow',
  component: TransactionRow,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div
        style={{ maxWidth: 800 }}
        className='border border-border-subtle dark:border-lines-base rounded-xl overflow-hidden bg-white dark:bg-surface-primary-panel'
      >
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof TransactionRow>;

export const VaultDeposit: Story = {
  args: {
    kind: 'deposit',
    label: 'Deposit',
    amount: '5,075 USDC',
    date: '20/04/2026 (14:32)',
    status: { label: 'Completed', variant: 'success' },
    showChevron: true,
  },
};

export const VaultRedemption: Story = {
  args: {
    kind: 'redeem',
    label: 'Redemption',
    amount: '1,000 USDC',
    date: '18/04/2026 (09:15)',
    status: { label: 'Processing', variant: 'processing' },
    showChevron: true,
  },
};

export const PortfolioDeposit: Story = {
  args: {
    kind: 'deposit',
    label: 'Deposit',
    amount: '+$1,075.00',
    date: 'Apr 20, 2026',
    status: { label: 'Completed', variant: 'success' },
  },
};

export const PortfolioRedeem: Story = {
  args: {
    kind: 'redeem',
    label: 'Redeem',
    amount: '-$500.00',
    date: 'Apr 18, 2026',
    status: { label: 'Processing', variant: 'processing' },
  },
};

export const Adapter_DepositCompleted: StoryObj<typeof VaultTransactionRow> = {
  render: () => (
    <VaultTransactionRow
      transaction={{
        id: 'tx_001',
        type: 'deposit',
        amount: 5075,
        vtokens: 4704.35,
        txHash: '5Kf7z...abc123',
        timestamp: '2026-04-20T14:32:00Z',
        status: 'confirmed',
      }}
    />
  ),
};

export const Adapter_Pending: StoryObj<typeof VaultTransactionRow> = {
  render: () => (
    <VaultTransactionRow
      transaction={{
        id: 'tx_004',
        type: 'deposit',
        amount: 200,
        vtokens: 163.93,
        txHash: '2Rt4w...jkl012',
        timestamp: '2026-04-26T09:00:00Z',
        status: 'pending',
      }}
    />
  ),
};
