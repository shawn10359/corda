import type { Meta, StoryObj } from '@storybook/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { FailedStep } from '@/components/vault/transaction-flow/FailedStep';

const meta: Meta<typeof FailedStep> = {
  title: 'Organisms/Vault/Transaction Flow/FailedStep',
  component: FailedStep,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <DialogPrimitive.Root open>
        <div
          style={{
            width: 476,
            margin: '0 auto',
            background: '#fff',
            borderRadius: 20,
          }}
        >
          <Story />
        </div>
      </DialogPrimitive.Root>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof FailedStep>;

export const DepositFailed: Story = {
  name: 'Deposit — Failed (solid retry)',
  args: {
    title: 'Deposit details',
    failureHeading: 'Transaction Failed',
    message: 'Your deposit could not be processed. No funds have been deducted from your wallet.',
    retryVariant: 'solid-dark',
    onCancel: () => {},
    onRetry: () => {},
  },
};

export const DepositCancelled: Story = {
  name: 'Deposit — Cancelled in wallet',
  args: {
    title: 'Deposit details',
    outcome: 'cancelled',
    message: 'You cancelled the request in your wallet. No funds were moved.',
    retryVariant: 'solid-dark',
    onCancel: () => {},
    onRetry: () => {},
  },
};

export const RedemptionFailed: Story = {
  name: 'Redemption — Failed (split retry)',
  args: {
    title: 'Transaction Failed',
    failureHeading: 'Transaction Failed',
    message: 'Your redemption request could not be processed. Please try again',
    retryVariant: 'split-dark',
    onCancel: () => {},
    onRetry: () => {},
  },
};
