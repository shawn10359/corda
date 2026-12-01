import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { ProductPopupModal } from '@/components/vault/ProductPopupModal';

const meta: Meta<typeof ProductPopupModal> = {
  title: 'Vault/ProductPopupModal',
  component: ProductPopupModal,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => {
    const [open, setOpen] = useState(true);
    return (
      <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base p-8'>
        <button type='button' onClick={() => setOpen(true)} className='font-display text-label-md text-text-black dark:text-text-primary underline'>
          Open
        </button>
        <ProductPopupModal open={open} onOpenChange={setOpen} />
      </div>
    );
  },
};
