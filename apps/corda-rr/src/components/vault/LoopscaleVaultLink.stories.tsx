import type { Meta, StoryObj } from '@storybook/react';
import { expect, screen, userEvent, within } from '@storybook/test';
import { PendingWalletProvider, WalletProvider } from '@/components/providers/WalletProvider';
import { LoopscaleVaultLink } from '@/components/vault/LoopscaleVaultLink';

/* Copy is a placeholder until legal signs off (TODO(PROT-3682)). */

const BUTTON = 'Open the EPIC vault on Loopscale';

/** Sets the link's state for the story, as config.loopscaleEnabled /
 *  config.loopscaleVaultUrl do. An empty URL means Loopscale's app. */
function withLoopscale(enabled: boolean, url = '') {
  window.ENV = { ...window.ENV, PUBLIC_LOOPSCALE_ENABLED: enabled ? '1' : '0', PUBLIC_LOOPSCALE_VAULT_URL: url };
}

const meta: Meta<typeof LoopscaleVaultLink> = {
  title: 'Vault/LoopscaleVaultLink',
  component: LoopscaleVaultLink,
  tags: ['autodocs'],
  args: { vtokenName: 'EPIC' },
  parameters: {
    docs: {
      description: {
        component:
          "Links to the EPIC vault on Loopscale's own UI, behind a leave-site notice. " +
          "It renders nothing when the link is switched off or the wallet isn't whitelisted for the vault. " +
          'By default it links to the EPIC vault page, https://app.loopscale.com/loops/epic-usdc/.',
      },
    },
  },
  decorators: [
    (Story) => (
      <div className='w-[400px] max-w-full'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: '1. Eligible investor',
  render: (args) => {
    withLoopscale(true);
    return (
      <WalletProvider>
        <LoopscaleVaultLink {...args} />
      </WalletProvider>
    );
  },
};

export const Notice: Story = {
  ...Default,
  name: '2. Leave-site notice',
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: BUTTON }));
    await expect(await screen.findByRole('link', { name: /continue to loopscale/i })).toBeInTheDocument();
  },
};

export const NotEligible: Story = {
  name: '3. Not eligible (hidden)',
  render: (args) => {
    withLoopscale(true);
    return (
      <PendingWalletProvider>
        <LoopscaleVaultLink {...args} />
      </PendingWalletProvider>
    );
  },
};

export const SwitchedOff: Story = {
  name: '4. Switched off (hidden)',
  render: (args) => {
    withLoopscale(false);
    return (
      <WalletProvider>
        <LoopscaleVaultLink {...args} />
      </WalletProvider>
    );
  },
};

/** The vault URL can be overridden by config. */
export const VaultPage: Story = {
  name: '5. Leave-site notice – vault page configured',
  render: (args) => {
    withLoopscale(true, 'https://app.loopscale.com/vault/epic');
    return (
      <WalletProvider>
        <LoopscaleVaultLink {...args} />
      </WalletProvider>
    );
  },
  play: Notice.play,
};

/** On a phone the notice rises from the bottom and its buttons stack. */
export const MobileNotice: Story = {
  ...Default,
  name: '6. Mobile – leave-site notice',
  parameters: { viewport: { defaultViewport: 'mobile1' } },
  play: Notice.play,
};
