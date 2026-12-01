import type { Meta, StoryObj } from '@storybook/react';
import { EstimateBox } from '@/components/ui/EstimateBox';

const meta: Meta<typeof EstimateBox> = {
  title: 'Atoms/EstimateBox',
  component: EstimateBox,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof EstimateBox>;

export const Default: Story = {
  args: {
    rows: [
      { label: "You'll receive (est.)", value: '915.4 vTokens' },
      { label: 'Estimated value', value: '≈ $1,000.0', muted: true },
    ],
  },
};

export const SingleRow: Story = {
  args: {
    rows: [{ label: "You'll receive (est.)", value: '915.4 vTokens' }],
  },
};

export const FourRows: Story = {
  args: {
    rows: [
      { label: 'Deposit amount', value: '1,000.00 USDC' },
      { label: "You'll receive (est.)", value: '915.4 vTokens' },
      { label: 'Estimated fees', value: '~$0.08', muted: true },
      { label: 'vToken Price', value: '1.092 USDC', muted: true },
    ],
  },
};
