import type { Meta, StoryObj } from '@storybook/react';
import { Navbar } from '@/components/layout/Navbar';

const meta: Meta<typeof Navbar> = {
  title: 'Organisms/Navbar',
  component: Navbar,
  tags: ['autodocs'],
  parameters: {
    layout: 'fullscreen',
  },
};

export default meta;
type Story = StoryObj<typeof Navbar>;

export const Connected: Story = {
  args: {
    walletAddress: 'CrdXk7mA...9f2e',
    email: 'investor@example.com',
    onChangeEmail: () => alert('Change email'),
    onDisconnect: () => alert('Disconnected'),
  },
};

export const Disconnected: Story = {
  args: {},
};
