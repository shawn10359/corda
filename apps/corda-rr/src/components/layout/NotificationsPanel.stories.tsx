import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { NotificationsPanel } from '@/components/layout/NotificationsPanel';

const meta: Meta<typeof NotificationsPanel> = {
  title: 'Layout/NotificationsPanel',
  component: NotificationsPanel,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<typeof meta>;

function Demo(props: React.ComponentProps<typeof NotificationsPanel>) {
  const [open, setOpen] = useState(true);
  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base'>
      <button type='button' onClick={() => setOpen(true)} className='m-8 font-display text-label-md text-text-black dark:text-text-primary underline'>
        Open panel
      </button>
      <NotificationsPanel {...props} open={open} onOpenChange={setOpen} />
    </div>
  );
}

export const Default: Story = {
  render: () => (
    <Demo
      open
      onOpenChange={() => undefined}
      notifications={[
        { id: '1', tone: 'status-changed', title: 'Deposit status changed', timestamp: '12 minutes ago', detailHref: '#' },
        { id: '2', tone: 'success', title: 'Deposit complete', timestamp: '12 minutes ago', detailHref: '#' },
        { id: '3', tone: 'success', title: 'Withdraw completed', timestamp: '12 minutes ago', detailHref: '#' },
        { id: '4', tone: 'status-changed', title: 'Withdraw Status changed', timestamp: '12 minutes ago', detailHref: '#' },
        { id: '5', tone: 'failed', title: 'Withdraw failed', timestamp: '12 minutes ago', detailHref: '#' },
      ]}
    />
  ),
};

export const Empty: Story = {
  render: () => <Demo open onOpenChange={() => undefined} notifications={[]} />,
};
