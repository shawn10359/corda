import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { PortfolioHeader } from '@/components/portfolio/PortfolioHeader';
import { RedemptionModal } from '@/components/vault/RedemptionModal';
import { DepositFlowModal } from '@/components/vault/DepositFlowModal';

const meta: Meta<typeof PortfolioHeader> = {
  title: 'Organisms/Portfolio/PortfolioHeader',
  component: PortfolioHeader,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof PortfolioHeader>;

export const EmptyState: Story = {
  args: {
    showActions: false,
  },
};

function WithActionsDemo() {
  const [depositOpen, setDepositOpen] = useState(false);
  const [redeemOpen, setRedeemOpen] = useState(false);
  return (
    <>
      <PortfolioHeader showActions onDeposit={() => setDepositOpen(true)} onWithdraw={() => setRedeemOpen(true)} />
      <DepositFlowModal
        open={depositOpen}
        onOpenChange={setDepositOpen}
        amount={1000}
        estimatedVTokens={926.78}
        priority='normal'
        walletAddress='CrdXk7mA...9f2e'
        onComplete={() => setDepositOpen(false)}
      />
      <RedemptionModal open={redeemOpen} onOpenChange={setRedeemOpen} />
    </>
  );
}

export const WithActions: Story = {
  render: () => <WithActionsDemo />,
};
