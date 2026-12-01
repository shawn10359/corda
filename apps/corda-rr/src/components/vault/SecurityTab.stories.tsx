import type { Meta, StoryObj } from '@storybook/react';
import { SecurityTab } from '@/components/vault/SecurityTab';

const meta: Meta<typeof SecurityTab> = {
  title: 'Organisms/Vault/SecurityTab',
  component: SecurityTab,
  tags: ['autodocs'],
  parameters: { layout: 'padded' },
};

export default meta;
type Story = StoryObj<typeof SecurityTab>;

export const Default: Story = {
  args: {},
};
