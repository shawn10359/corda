import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { ExportModal } from '@/components/portfolio/ExportModal';

const meta: Meta<typeof ExportModal> = {
  title: 'Organisms/Portfolio/ExportModal',
  component: ExportModal,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof ExportModal>;

function ExportModalDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div style={{ minHeight: 600, padding: 24 }} className='bg-surface-warm-white dark:bg-surface-base'>
      <button type='button' onClick={() => setOpen(true)} className='bg-text-charcoal text-white px-4 py-2 rounded-md font-display font-medium text-body-md'>
        Open export
      </button>
      <ExportModal open={open} onOpenChange={setOpen} />
    </div>
  );
}

export const Default: Story = {
  render: () => <ExportModalDemo />,
};
