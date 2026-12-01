import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { RedemptionModal } from '@/components/vault/RedemptionModal';

const meta: Meta<typeof RedemptionModal> = {
  title: 'Organisms/Vault/RedemptionModal',
  component: RedemptionModal,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof RedemptionModal>;

function ModalDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div className='min-h-[600px] bg-surface-warm-white dark:bg-surface-base p-10'>
      <button type='button' onClick={() => setOpen(true)} className='font-display text-body-md px-4 py-2 rounded-md bg-text-charcoal text-white'>
        Open redeem
      </button>
      <RedemptionModal open={open} onOpenChange={setOpen} />
    </div>
  );
}

export const Default: Story = {
  render: () => <ModalDemo />,
};
