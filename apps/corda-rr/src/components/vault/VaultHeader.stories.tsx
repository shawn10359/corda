import type { Meta, StoryObj } from '@storybook/react';
import { VaultHeader } from '@/components/vault/VaultHeader';
import { VAULT } from '@/lib/mock-data';

const meta: Meta<typeof VaultHeader> = {
  title: 'Organisms/Vault/VaultHeader',
  component: VaultHeader,
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
};

export default meta;
type Story = StoryObj<typeof VaultHeader>;

export const Default: Story = {
  args: {
    vault: VAULT,
  },
};

export const Paused: Story = {
  args: {
    vault: { ...VAULT, status: 'Paused' },
  },
};

export const Closed: Story = {
  args: {
    vault: { ...VAULT, status: 'Closed' },
  },
};
