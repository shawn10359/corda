import type { Meta, StoryObj } from '@storybook/react';
import { expect, screen, userEvent, waitFor } from '@storybook/test';
import { resetScenarios, setScenarios } from '@/lib/scenarios';
import { WALLET_APPROVAL_PROMPT } from '@/lib/transaction-error';
import { DepositFlowModal } from '@/components/vault/DepositFlowModal';

const meta: Meta<typeof DepositFlowModal> = {
  title: 'Organisms/Vault/DepositFlowModal',
  component: DepositFlowModal,
  tags: ['autodocs'],
  args: {
    open: true,
    amount: 10043.23,
    estimatedVTokens: 9308.83,
    priority: 'normal',
    walletAddress: 'CrdXk7mA...9f2e',
    onOpenChange: () => {},
    onComplete: () => {},
  },
  decorators: [
    (Story, ctx) => {
      resetScenarios();
      const overrides = (ctx.parameters as { scenarios?: Parameters<typeof setScenarios>[0] }).scenarios;
      if (overrides) setScenarios(overrides);
      return <Story />;
    },
  ],
};

export default meta;
type Story = StoryObj<typeof DepositFlowModal>;

// Confirm is gated on every offering document, so tick whatever the review
// step renders rather than a fixed count.
const acceptToSAndConfirm = async () => {
  const checkboxes = await screen.findAllByRole('checkbox');
  for (const checkbox of checkboxes) {
    await userEvent.click(checkbox);
  }
  const confirm = await screen.findByRole('button', {
    name: /Confirm Deposit/i,
  });
  await userEvent.click(confirm);
};

export const Review: Story = {
  name: '1. Review (default happy path)',
};

export const Submitting: Story = {
  name: '2. Submitting (slow API → wallet-confirm banner visible)',
  parameters: { scenarios: { submitDeposit: 'slow' } },
  play: async () => {
    await acceptToSAndConfirm();
    await waitFor(() => expect(screen.getByText(WALLET_APPROVAL_PROMPT)).toBeInTheDocument(), { timeout: 1500 });
  },
};

export const Failed: Story = {
  name: '3. Failed (API rejects on submit)',
  parameters: { scenarios: { submitDeposit: 'fail' } },
  play: async () => {
    await acceptToSAndConfirm();
    await waitFor(() => expect(screen.getByText(/Transaction Failed/i)).toBeInTheDocument(), { timeout: 4000 });
  },
};

/**
 * The deposit hook auto-advances `confirming` → `confirmed` after an
 * 8s confirmation poll. To keep stories fast, the Confirming and
 * Confirmed states are rendered as visual-only stories — open them and
 * click Confirm to walk through manually.
 */
export const Confirming: Story = {
  name: '4. Confirming (visual-only, no auto-play)',
  parameters: { scenarios: { submitDeposit: 'success' } },
};

export const Confirmed: Story = {
  name: '5. Confirmed (visual-only, no auto-play)',
  parameters: { scenarios: { submitDeposit: 'success' } },
};

export const ConfirmDisabledWithoutToS: Story = {
  name: '6. ToS unchecked → Confirm disabled',
  play: async () => {
    const confirm = await screen.findByRole('button', {
      name: /Confirm Deposit/i,
    });
    expect(confirm).toBeDisabled();
  },
};
