import type { Meta, StoryObj } from '@storybook/react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ConfirmedStep } from '@/components/vault/transaction-flow/ConfirmedStep';

const meta: Meta<typeof ConfirmedStep> = {
  title: 'Organisms/Vault/Transaction Flow/ConfirmedStep',
  component: ConfirmedStep,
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
type Story = StoryObj<typeof ConfirmedStep>;

export const DepositSubmitted: Story = {
  name: 'Deposit — Submitted',
  args: {
    title: 'Deposit details',
    successHeading: 'Deposit Submitted',
    successBody: 'Your deposit is being confirmed on the network. vTokens will be minted once the transaction is completed. No further action is required.',
    walletPillShort: '0xt4314...19dr',
    walletPillFull: '0xt431419dr',
    explorerUrl: '#',
    primaryRow: { label: 'Deposit Amount', value: '12,345.00 USDC' },
    detailRows: [
      { label: 'Total estimate receive', value: '4,996.893 vToken' },
      { label: 'vToken Price', value: '0.12 USDC' },
      { label: 'Price date', value: 'August 18, 2026' },
      { label: 'Deposit Address', value: '0xAbc...1234', mono: true },
    ],
    primaryAction: { label: 'Done', onClick: () => undefined },
    secondaryAction: { label: 'Go to Portfolio', onClick: () => undefined },
    trackLink: { label: 'Track Deposit', href: '#' },
  },
};

export const RedemptionSubmitted: Story = {
  name: 'Redemption — Submitted',
  args: {
    title: 'Redemption Request Submitted',
    successHeading: 'Redemption Request Submitted',
    successBody: 'Your funds will be sent directly to your wallet once the curator processes your request. No further action is needed from you.',
    walletPillShort: '0xt4314...19dr',
    explorerUrl: '#',
    primaryRow: { label: 'Redemption Amount', value: '5000.00 vToken' },
    feesBreakdown: {
      summaryLabel: 'Fees',
      summaryValue: '1234',
      rows: [
        { label: 'Estimated fees', value: '1234' },
        { label: 'Estimated Redemption fees', value: '1234' },
        { label: 'Fee placeholder', value: '1234' },
      ],
    },
    detailRows: [
      { label: 'Net Amount to Receive', value: '10,043.23 USDC' },
      { label: 'Redemption Mode', value: 'NAV-based redemption' },
      { label: 'vToken price', value: '$0.123 per vToken' },
      { label: 'Expected Settlement', value: '1-3 business days' },
    ],
    primaryAction: { label: 'Done', onClick: () => undefined },
    secondaryAction: { label: 'Go to Portfolio', onClick: () => undefined },
    trackLink: { label: 'Track Redemption', href: '#' },
  },
};
