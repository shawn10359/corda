import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { TransactionDetailModal } from '@/components/vault/TransactionDetailModal';

const meta: Meta<typeof TransactionDetailModal> = {
  title: 'Vault/TransactionDetailModal',
  component: TransactionDetailModal,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<typeof meta>;

function Demo(props: React.ComponentProps<typeof TransactionDetailModal>) {
  const [open, setOpen] = useState(true);
  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base p-8'>
      <button type='button' className='font-display text-label-md text-text-black dark:text-text-primary underline' onClick={() => setOpen(true)}>
        Open
      </button>
      <TransactionDetailModal {...props} open={open} onOpenChange={setOpen} />
    </div>
  );
}

export const Deposit_Confirming: Story = {
  render: () => (
    <Demo
      open
      onOpenChange={() => undefined}
      variant='deposit'
      status='confirming'
      callout={{ label: 'EPIC arrives:', value: 'T+1 business day' }}
      amountRows={[
        { label: 'Deposit Amount', value: '10,043.23 USDC' },
        { label: 'vTokens Received', value: '2,200.00' },
        { label: 'Deposit fee', value: '$0.00', info: 'Corda charges no deposit fee.' },
        { label: 'Network fee', value: 'Covered by Corda Protocol', info: 'Solana transaction fee, paid by Corda Protocol.' },
      ]}
      detailRows={[
        { label: 'Status', value: '', statusPill: { label: 'Pending', tone: 'pending' } },
        { label: 'Deposited on', value: 'April 22, 2025, 15:32 PM' },
        { label: 'Deposit Address', value: 'J4AJ...MAAP', copyable: 'J4AJ...MAAP' },
        { label: 'Transaction ID', value: 'af2234g3gbc...122grw4g434', copyable: 'af2234g3gbc...122grw4g434' },
        { label: '', value: '', externalLink: 'https://explorer.solana.com/tx/example' },
      ]}
    />
  ),
};

export const Redemption_Submitted: Story = {
  render: () => (
    <Demo
      open
      onOpenChange={() => undefined}
      variant='redemption'
      status='confirming'
      callout={{ label: 'Estimated settlement:', value: 'April 23' }}
      amountRows={[
        { label: 'Redemption Amount', value: '5,000.00 vToken' },
        { label: 'Estimated redemption fee (0.40%)', value: '20.00 USDC', info: 'Charged once, deducted from the USDC you receive.' },
        { label: 'Network fee', value: 'Covered by Corda Protocol', info: 'Solana transaction fee, paid by Corda Protocol.' },
        { label: 'Price update used', value: '$0.21 per vToken', info: 'The vToken price this redemption settled at.' },
      ]}
      detailRows={[
        { label: 'Status', value: '', statusPill: { label: 'Pending', tone: 'pending' } },
        { label: 'Requested on', value: 'April 22, 2025, 15:32 PM' },
        { label: 'Processing started', value: 'April 22, 2025, 15:32 PM' },
        { label: 'Redemption Address', value: 'J4AJ...MAAP', copyable: 'J4AJ...MAAP' },
        { label: 'Transaction ID', value: 'af2234g3gbc...122grw4g434', copyable: 'af2234g3gbc...122grw4g434' },
        { value: '22/04/26, 16:21 PM', label: '', emphasis: 'muted' },
        { label: '', value: '', externalLink: 'https://explorer.solana.com/tx/example' },
      ]}
    />
  ),
};

export const Deposit_Completed: Story = {
  render: () => (
    <Demo
      open
      onOpenChange={() => undefined}
      variant='deposit'
      status='completed'
      amountRows={[
        { label: 'Deposit Amount', value: '10,043.23 USDC' },
        { label: 'vTokens Received', value: '2,200.00' },
        { label: 'Deposit fee', value: '$0.00', info: 'Corda charges no deposit fee.' },
        { label: 'Network fee', value: 'Covered by Corda Protocol', info: 'Solana transaction fee, paid by Corda Protocol.' },
      ]}
      detailRows={[
        { label: 'Status', value: '', statusPill: { label: 'Completed', tone: 'success' } },
        { label: 'Deposited on', value: 'April 22, 2025, 15:32 PM' },
        { label: 'Deposit Address', value: 'J4AJ...MAAP', copyable: 'J4AJ...MAAP' },
        { label: 'Transaction ID', value: 'af2234g3gbc...122grw4g434', copyable: 'af2234g3gbc...122grw4g434' },
      ]}
    />
  ),
};
