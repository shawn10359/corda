import type { Meta, StoryObj } from '@storybook/react';
import { PortfolioTransactionTable } from '@/components/portfolio/PortfolioTransactionTable';
import { MOCK_PORTFOLIO_TRANSACTIONS } from '@/lib/mock-data';

const meta: Meta<typeof PortfolioTransactionTable> = {
  title: 'Organisms/Portfolio/PortfolioTransactionTable',
  component: PortfolioTransactionTable,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 1180, padding: 24, background: '#F5F0EB' }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof PortfolioTransactionTable>;

export const Default: Story = {
  args: {
    transactions: MOCK_PORTFOLIO_TRANSACTIONS,
  },
};

export const Empty: Story = {
  args: {
    transactions: [],
  },
};

export const ManyRows: Story = {
  args: {
    transactions: [
      ...MOCK_PORTFOLIO_TRANSACTIONS,
      ...MOCK_PORTFOLIO_TRANSACTIONS.map((tx, i) => ({
        ...tx,
        id: `${tx.id}_dup_${i}`,
      })),
      ...MOCK_PORTFOLIO_TRANSACTIONS.map((tx, i) => ({
        ...tx,
        id: `${tx.id}_dup2_${i}`,
      })),
    ],
  },
};
