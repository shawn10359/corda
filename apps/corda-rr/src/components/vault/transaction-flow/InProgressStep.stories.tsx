import type { Meta, StoryObj } from '@storybook/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { WALLET_APPROVAL_PROMPT } from '@/lib/transaction-error';
import { InProgressStep } from '@/components/vault/transaction-flow/InProgressStep';

const meta: Meta<typeof InProgressStep> = {
  title: 'Organisms/Vault/Transaction Flow/InProgressStep',
  component: InProgressStep,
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
type Story = StoryObj<typeof InProgressStep>;

const depositSummary = [
  { label: 'Deposit Amount', value: '10,043.23 USDC' },
  { label: 'vTokens Received', value: '9,308.83' },
  { label: 'Fees', value: '~$0.82' },
  { label: 'Wallet', value: 'CrdXk7mA...9f2e', mono: true, copyable: true },
];

const redemptionSummary = [
  { label: 'Redemption Amount', value: '10,043.23 vToken' },
  { label: 'Estimated instant fees', value: '5 USDC', hasInfo: true },
  { label: 'vToken Price', value: '1.079 USDC' },
  { label: 'Redemption Mode', value: 'NAV-based redemption', hasInfo: true },
  { label: 'Settlement Time', value: '1-3 business days' },
  { label: 'Destination Wallet', value: 'CrdXk7mA...9f2e', mono: true },
];

export const DepositSubmitting: Story = {
  name: 'Deposit — Submitting',
  args: {
    title: 'Deposit details',
    showProgressBar: true,
    stage: 'submitting',
    bannerText: WALLET_APPROVAL_PROMPT,
    summaryRows: depositSummary,
    showNotificationPrefs: true,
    notifications: true,
    onNotificationsToggle: () => {},
    onClose: () => {},
  },
};

export const DepositConfirming: Story = {
  name: 'Deposit — Confirming',
  args: {
    title: 'Deposit details',
    showProgressBar: true,
    stage: 'confirming',
    confirmations: 7,
    requiredConfirmations: 12,
    bannerText: 'Waiting for network confirmation',
    summaryRows: depositSummary,
    transactionId: {
      label: 'Transaction ID',
      short: '0xt43147...19dr',
      explorerUrl: '#',
    },
    showNotificationPrefs: true,
    showCopyDetails: true,
    notifications: true,
    onNotificationsToggle: () => {},
    onClose: () => {},
  },
};

export const RedemptionSubmitting: Story = {
  name: 'Redemption — Submitting (no progress bar)',
  args: {
    title: 'Submitting Redemption Request',
    showProgressBar: false,
    bannerText: WALLET_APPROVAL_PROMPT,
    bannerIcon: 'spinner',
    summaryRows: redemptionSummary,
    onClose: () => {},
  },
};
