import type { Meta, StoryObj } from '@storybook/react';
import { InvestorEligibilityModal } from '@/components/vault/InvestorEligibilityModal';

const meta: Meta<typeof InvestorEligibilityModal> = {
  title: 'Organisms/Vault/InvestorEligibilityModal',
  component: InvestorEligibilityModal,
  tags: ['autodocs'],
  args: {
    open: true,
    onOpenChange: () => {},
    onAccept: () => {},
    onDecline: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof InvestorEligibilityModal>;

export const Default: Story = {};
