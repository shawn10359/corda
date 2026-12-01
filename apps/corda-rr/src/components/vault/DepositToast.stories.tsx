import type { Meta, StoryObj } from '@storybook/react';
import { DepositToast } from '@/components/vault/DepositToast';

const meta: Meta<typeof DepositToast> = {
  title: 'Molecules/DepositToast',
  component: DepositToast,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ padding: 40 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof DepositToast>;

export const Submitting: Story = {
  args: {
    status: 'submitting',
    onOpen: () => alert('Open modal'),
  },
};

export const Confirming: Story = {
  args: {
    status: 'confirming',
    onOpen: () => alert('Open modal'),
  },
};

export const Confirmed: Story = {
  args: {
    status: 'confirmed',
    txHash: '5xK7mA...9f2e',
    onDismiss: () => alert('Dismissed'),
  },
};

export const Failed: Story = {
  args: {
    status: 'failed',
    onDismiss: () => alert('Dismissed'),
    onRetry: () => alert('Retry'),
  },
};

export const Expired: Story = {
  args: {
    status: 'expired',
    onDismiss: () => alert('Dismissed'),
    onRetry: () => alert('Retry'),
  },
};

export const Cancelled: Story = {
  args: {
    status: 'cancelled',
    onDismiss: () => alert('Dismissed'),
    onRetry: () => alert('Retry'),
  },
};
