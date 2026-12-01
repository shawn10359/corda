import type { Meta, StoryObj } from '@storybook/react';
import { expect, screen, userEvent, waitFor } from '@storybook/test';
import { resetScenarios, setScenarios } from '@/lib/scenarios';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { VAULT } from '@/lib/mock-data';
import { DepositSidebar } from '@/components/vault/DepositSidebar';

const meta: Meta<typeof DepositSidebar> = {
  title: 'Organisms/Vault/DepositSidebar',
  component: DepositSidebar,
  tags: ['autodocs'],
  decorators: [
    (Story, ctx) => {
      resetScenarios();
      const overrides = (ctx.parameters as { scenarios?: Parameters<typeof setScenarios>[0] }).scenarios;
      if (overrides) setScenarios(overrides);
      return (
        <div style={{ maxWidth: 380, margin: '0 auto' }}>
          <Story />
        </div>
      );
    },
  ],
};

export default meta;
type Story = StoryObj<typeof DepositSidebar>;

export const Default: Story = {
  name: '1. Default (empty)',
};

export const ReviewModalFailsOnSubmit: Story = {
  name: '2. End-to-end: Review opens → submit fails → Try Again visible',
  parameters: { scenarios: { submitDeposit: 'fail' } },
  play: async ({ canvasElement }) => {
    // 1. Fill in an amount above the minimum.
    const amountInput = canvasElement.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
    if (!amountInput) throw new Error('amount input not found');
    await userEvent.click(amountInput);
    await userEvent.type(amountInput, '5000');

    // 2. Click Review (button text changes from "Deposit · Min..." to "Review").
    const reviewBtn = await screen.findByRole('button', { name: /Review/i });
    await userEvent.click(reviewBtn);

    // 3. Accept every offering document in the modal and click Confirm Deposit.
    const checkboxes = await screen.findAllByRole('checkbox');
    for (const checkbox of checkboxes) {
      await userEvent.click(checkbox);
    }
    const confirm = await screen.findByRole('button', {
      name: /Confirm Deposit/i,
    });
    await userEvent.click(confirm);

    // 4. The mock rejects after ~2s; the Failed modal appears.
    await waitFor(() => expect(screen.getByText(/Transaction Failed/i)).toBeInTheDocument(), { timeout: 4000 });
  },
};

/** Redeem tab under the $1,000 minimum (PROT-3453). At a $1.25 NAV,
 *  anything under 800 EPIC is flagged and Redeem stays disabled. */
export const RedeemBelowMinimum: Story = {
  name: '3. Redeem at a $1.25 NAV ($1,000 minimum)',
  args: { defaultMode: 'redeem' },
  decorators: [
    (Story) => (
      <VaultProvider vault={{ ...VAULT, vtokenPrice: 1.25, usdcUsdPrice: 1, isRedeemable: true }}>
        <Story />
      </VaultProvider>
    ),
  ],
};
