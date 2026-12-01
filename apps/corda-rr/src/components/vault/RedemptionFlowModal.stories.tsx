import type { Meta, StoryObj } from '@storybook/react';
import { expect, screen, userEvent, waitFor } from '@storybook/test';
import { resetScenarios, setScenarios } from '@/lib/scenarios';
import { RedemptionFlowModal } from '@/components/vault/RedemptionFlowModal';

const meta: Meta<typeof RedemptionFlowModal> = {
  title: 'Organisms/Vault/RedemptionFlowModal',
  component: RedemptionFlowModal,
  tags: ['autodocs'],
  args: {
    open: true,
    amount: 10043.23,
    method: 'instant',
    usdcEstimate: 9308.83,
    fees: 5,
    walletAddress: 'CrdXk7mA...9f2e',
    onOpenChange: () => {},
    onComplete: () => {},
  },
  decorators: [
    (Story, ctx) => {
      // Each story declares its scenario via parameters.scenarios. We
      // reset before applying so a story without parameters always
      // starts from the deterministic happy-path defaults.
      resetScenarios();
      const overrides = (ctx.parameters as { scenarios?: Parameters<typeof setScenarios>[0] }).scenarios;
      if (overrides) setScenarios(overrides);
      return <Story />;
    },
  ],
};

export default meta;
type Story = StoryObj<typeof RedemptionFlowModal>;

const acceptToSAndConfirm = async () => {
  for (const checkbox of await screen.findAllByRole('checkbox')) {
    await userEvent.click(checkbox);
  }
  const confirm = await screen.findByRole('button', {
    name: /Confirm Redemption/i,
  });
  await userEvent.click(confirm);
};

export const Review: Story = {
  name: '1. Review (default happy path)',
};

export const Submitting: Story = {
  name: '2. Submitting (slow API → spinner stays visible)',
  parameters: { scenarios: { submitRedemption: 'slow' } },
  play: async () => {
    await acceptToSAndConfirm();
    await waitFor(() => expect(screen.getByText(/Submitting Redemption Request/i)).toBeInTheDocument(), { timeout: 1500 });
  },
};

export const Submitted: Story = {
  name: '3. Submitted (success)',
  parameters: { scenarios: { submitRedemption: 'success' } },
  play: async () => {
    await acceptToSAndConfirm();
    await waitFor(() => expect(screen.getByText(/Redemption Request Submitted/i)).toBeInTheDocument(), { timeout: 4000 });
  },
};

export const Failed: Story = {
  name: '4. Failed (API rejects)',
  parameters: { scenarios: { submitRedemption: 'fail' } },
  play: async () => {
    await acceptToSAndConfirm();
    await waitFor(() => expect(screen.getByText(/Transaction Failed/i)).toBeInTheDocument(), { timeout: 4000 });
  },
};

export const ConfirmDisabledWithoutToS: Story = {
  name: '5. ToS unchecked → Confirm disabled',
  play: async () => {
    const confirm = await screen.findByRole('button', {
      name: /Confirm Redemption/i,
    });
    expect(confirm).toBeDisabled();
  },
};
