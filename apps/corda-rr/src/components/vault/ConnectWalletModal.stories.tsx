import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, screen, userEvent, waitFor } from '@storybook/test';
import { ConnectWalletModal } from '@/components/vault/ConnectWalletModal';
import { WalletProvider } from '@/components/providers/WalletProvider';
import { resetScenarios, setScenarios } from '@/lib/scenarios';

function ConnectWalletModalDemo() {
  const [open, setOpen] = useState(true);
  return <ConnectWalletModal open={open} onOpenChange={setOpen} onConnected={() => setOpen(false)} />;
}

const meta: Meta<typeof ConnectWalletModal> = {
  title: 'Organisms/Vault/ConnectWalletModal',
  component: ConnectWalletModal,
  tags: ['autodocs'],
  decorators: [
    (Story, ctx) => {
      resetScenarios();
      const overrides = (ctx.parameters as { scenarios?: Parameters<typeof setScenarios>[0] }).scenarios;
      if (overrides) setScenarios(overrides);
      return (
        <WalletProvider>
          <Story />
        </WalletProvider>
      );
    },
  ],
};

export default meta;
type Story = StoryObj<typeof ConnectWalletModal>;

export const Default: Story = {
  name: '1. Default (wallet list)',
  render: () => <ConnectWalletModalDemo />,
};

export const ConnectionRejected: Story = {
  name: '2. Connection rejected by wallet',
  render: () => <ConnectWalletModalDemo />,
  parameters: { scenarios: { connectWallet: 'rejected' } },
  play: async () => {
    const phantom = await screen.findByRole('button', { name: /Phantom/i });
    await userEvent.click(phantom);
    await waitFor(() => expect(screen.getByText(/Connection rejected by wallet/i)).toBeInTheDocument(), { timeout: 2000 });
  },
};
