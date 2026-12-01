import type { Meta, StoryObj } from '@storybook/react';
import { expect, screen, userEvent, within } from '@storybook/test';
import { PendingWalletProvider, WalletProvider } from '@/components/providers/WalletProvider';
import { DepositSidebar } from '@/components/vault/DepositSidebar';
import { RedeemRoutePicker } from '@/components/vault/MultiliquidRedeemOption';

/* ══════════════════════════════════════════════════════════════
   Design states for the Multiliquid redeem route (PROT-3687)
   ------------------------------------------------------------
   The Redeem box with its two routes — Standard (the default) and
   Multiliquid — the leave-site notice, the hidden and paused states,
   and mobile. Copy is the PROT-3688 placeholder until legal signs off.
   ══════════════════════════════════════════════════════════════ */

const MULTILIQUID_BUTTON = 'Redeem instantly via Multiliquid';

/** Sets the link's state for the story, as config.multiliquidEnabled does. */
function withMultiliquid(state: boolean | 'paused') {
  window.ENV = { ...window.ENV, PUBLIC_MULTILIQUID_ENABLED: state === 'paused' ? 'paused' : state ? '1' : '0' };
}

function RedeemBox({ state, pending = false }: { state: boolean | 'paused'; pending?: boolean }) {
  withMultiliquid(state);
  const Provider = pending ? PendingWalletProvider : WalletProvider;
  return (
    <Provider>
      <DepositSidebar defaultMode='redeem' isRedeemable />
    </Provider>
  );
}

const meta: Meta<typeof DepositSidebar> = {
  title: 'Vault/RedeemRoutes',
  component: DepositSidebar,
  parameters: {
    docs: {
      description: {
        component:
          "When the Multiliquid link is on, the Redeem box offers two routes: Standard (T+2, the default) and Multiliquid (instant, on Multiliquid's site). " +
          'Picking Multiliquid swaps the Redeem button for one that opens the leave-site notice.',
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

async function pickMultiliquid(canvasElement: HTMLElement) {
  await userEvent.click(within(canvasElement).getByRole('radio', { name: /^Multiliquid/ }));
}

export const StandardSelected: Story = {
  name: '1. Routes – standard selected (default)',
  render: () => <RedeemBox state />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('radio', { name: /^Standard/ })).toHaveAttribute('aria-checked', 'true');
  },
};

export const MultiliquidSelected: Story = {
  name: '2. Routes – Multiliquid selected',
  render: () => <RedeemBox state />,
  play: async ({ canvasElement }) => {
    await pickMultiliquid(canvasElement);
    await expect(within(canvasElement).getByRole('button', { name: MULTILIQUID_BUTTON })).toBeVisible();
  },
};

export const Notice: Story = {
  name: '3. Leave-site notice',
  render: () => <RedeemBox state />,
  play: async ({ canvasElement }) => {
    await pickMultiliquid(canvasElement);
    await userEvent.click(within(canvasElement).getByRole('button', { name: MULTILIQUID_BUTTON }));
    await expect(await screen.findByRole('link', { name: /continue to multiliquid/i })).toBeInTheDocument();
  },
};

/** Metalayer paused or out of liquidity: Multiliquid stays visible but
 *  can't be picked, and the standard route is unaffected. */
export const Paused: Story = {
  name: '4. Routes – Multiliquid paused',
  render: () => <RedeemBox state='paused' />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('radio', { name: /^Multiliquid/ })).toBeDisabled();
  },
};

/** Wallet not whitelisted for the vault: no routes, only the standard button. */
export const NotEligible: Story = {
  name: '5. Not eligible (hidden)',
  render: () => <RedeemBox state pending />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('radiogroup')).toBeNull();
  },
};

export const SwitchedOff: Story = {
  name: '6. Switched off (hidden)',
  render: () => <RedeemBox state={false} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('radiogroup')).toBeNull();
  },
};

/** With an amount entered, the Standard tile shows what it would pay. */
export const WithAmount: Story = {
  name: '7. Picker – amount entered',
  render: () => <RedeemRoutePicker value='standard' onChange={() => {}} fee='0.40' standardReceiveUsdc={10_245.32} />,
};

export const MobileNotice: Story = {
  ...Notice,
  name: '8. Mobile – leave-site notice',
  parameters: { viewport: { defaultViewport: 'mobile1' } },
};
