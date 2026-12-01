import type { Meta, StoryObj } from '@storybook/react';
import { ActivityTable } from '@/components/vault/ActivityTable';
import { MOCK_TRANSACTIONS } from '@/lib/mock-data';

const meta: Meta<typeof ActivityTable> = {
  title: 'Organisms/Vault/ActivityTable',
  component: ActivityTable,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof ActivityTable>;

export const Default: Story = {
  args: {
    title: 'Transactions',
    transactions: MOCK_TRANSACTIONS,
  },
};

export const Empty: Story = {
  args: {
    title: 'Transactions',
    transactions: [],
  },
};
