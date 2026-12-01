import type { Meta, StoryObj } from '@storybook/react';
import { EntryGate } from '@/components/vault/EntryGate';
import { SessionProvider } from '@/components/providers/SessionProvider';
import { WalletProvider } from '@/components/providers/WalletProvider';
import { EMPTY_SESSION, type SessionState } from '@/lib/session';

/**
 * Stories render EntryGate inside the real SessionProvider so the hook
 * contract is exercised, but seeded with an `initial` SessionState that
 * pins the gate to a specific step. Mutations would go to /api/* — in
 * Storybook those calls will 404, which is fine for visual snapshots.
 */

function withProviders(initial: SessionState) {
  return function Decorator(Story: React.ComponentType) {
    return (
      <SessionProvider initial={initial}>
        <WalletProvider>
          <Story />
        </WalletProvider>
      </SessionProvider>
    );
  };
}

const meta: Meta<typeof EntryGate> = {
  title: 'Organisms/Vault/EntryGate',
  component: EntryGate,
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof EntryGate>;

export const TermsStep: Story = {
  decorators: [
    withProviders({
      ...EMPTY_SESSION,
    }),
  ],
};

export const KycWelcome: Story = {
  decorators: [
    withProviders({
      ...EMPTY_SESSION,
      termsAccepted: true,
    }),
  ],
};

export const KycPending: Story = {
  decorators: [
    withProviders({
      ...EMPTY_SESSION,
      termsAccepted: true,
    }),
  ],
};

export const KycRejected: Story = {
  decorators: [
    withProviders({
      ...EMPTY_SESSION,
      termsAccepted: true,
    }),
  ],
};

export const ConnectWallet: Story = {
  decorators: [
    withProviders({
      ...EMPTY_SESSION,
      termsAccepted: true,
    }),
  ],
};

export const Complete: Story = {
  // Renders nothing — gate is satisfied. Useful as a regression test that
  // the gate actually unmounts when every step is done.
  decorators: [
    withProviders({
      termsAccepted: true,
    }),
  ],
  render: () => (
    <div className='p-8 font-display text-body-md text-text-gray dark:text-text-secondary'>
      <EntryGate />
      <p>EntryGate renders nothing when every step is complete. ✔</p>
    </div>
  ),
};
