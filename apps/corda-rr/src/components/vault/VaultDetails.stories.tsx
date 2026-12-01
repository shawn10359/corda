import type { Meta, StoryObj } from '@storybook/react';
import { VaultDetails } from '@/components/vault/VaultDetails';

const meta: Meta<typeof VaultDetails> = {
  title: 'Organisms/Vault/VaultDetails',
  component: VaultDetails,
  tags: ['autodocs'],
  parameters: { layout: 'padded' },
};

export default meta;
type Story = StoryObj<typeof VaultDetails>;

export const Default: Story = {
  args: {},
};
