import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { GetNotifiedModal } from '@/components/vault/GetNotifiedModal';
import type { NotifyResult } from '@/lib/notify-api';
import { TURNSTILE_TEST_SITE_KEY } from '@/components/ui/TurnstileWidget';

const meta: Meta<typeof GetNotifiedModal> = {
  title: 'Vault/GetNotifiedModal',
  component: GetNotifiedModal,
  parameters: { layout: 'fullscreen' },
};
export default meta;
type Story = StoryObj<typeof meta>;

/** Resolves after a short delay so the submitting state is visible. */
const respondWith = (result: NotifyResult) => () => new Promise<NotifyResult>((resolve) => setTimeout(() => resolve(result), 600));

function Harness({ onSubmit }: { onSubmit: () => Promise<NotifyResult> }) {
  const [open, setOpen] = useState(true);
  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base p-8'>
      <button type='button' onClick={() => setOpen(true)} className='font-display text-label-md text-text-black dark:text-text-primary underline'>
        Open
      </button>
      <GetNotifiedModal
        open={open}
        onOpenChange={setOpen}
        title='Get notified when the T-Bills Vault goes live'
        siteKey={TURNSTILE_TEST_SITE_KEY}
        onSubmit={onSubmit}
      />
    </div>
  );
}

export const Default: Story = {
  render: () => <Harness onSubmit={respondWith({ ok: true })} />,
};

export const RateLimited: Story = {
  render: () => <Harness onSubmit={respondWith({ ok: false, error: 'rate_limited' })} />,
};

export const Unavailable: Story = {
  render: () => <Harness onSubmit={respondWith({ ok: false, error: 'unavailable' })} />,
};
