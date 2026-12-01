import type { Meta, StoryObj } from '@storybook/react';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';

const meta: Meta<typeof QuickDetailChip> = {
  title: 'Atoms/QuickDetailChip',
  component: QuickDetailChip,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof QuickDetailChip>;

export const Success: Story = {
  args: { label: 'Completed', variant: 'success' },
};

export const Warning: Story = {
  args: { label: 'Pending', variant: 'warning' },
};

export const Error: Story = {
  args: { label: 'Failed', variant: 'error' },
};

export const Neutral: Story = {
  args: { label: 'Finished', variant: 'neutral' },
};

export const Network: Story = {
  args: { label: 'Solana', variant: 'network' },
};

export const NoDot: Story = {
  args: { label: 'Running', variant: 'success', showDot: false },
};
