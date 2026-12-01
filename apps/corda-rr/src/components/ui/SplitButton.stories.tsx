import type { Meta, StoryObj } from '@storybook/react';
import { SplitButton } from '@/components/ui/SplitButton';

/* ══════════════════════════════════════════════════════════════
   SplitButton Stories
   ------------------------------------------------------------
   This is the REFERENCE PATTERN for Storybook stories.
   All other component stories should follow the same structure.
   ══════════════════════════════════════════════════════════════ */

const meta: Meta<typeof SplitButton> = {
  title: 'Atoms/SplitButton',
  component: SplitButton,
  tags: ['autodocs'],
  argTypes: {
    size: {
      control: 'select',
      options: ['small', 'normal', 'full'],
    },
    variant: {
      control: 'select',
      options: ['split', 'solid', 'outlined'],
    },
    disabled: { control: 'boolean' },
    loading: { control: 'boolean' },
    label: { control: 'text' },
    icon: { control: 'text' },
  },
};

export default meta;
type Story = StoryObj<typeof SplitButton>;

export const Default: Story = {
  args: {
    label: 'Get Early Access',
    icon: '↗',
  },
};

export const Small: Story = {
  args: {
    label: 'Get Early Access',
    icon: '↗',
    size: 'small',
  },
};

export const FullWidth: Story = {
  args: {
    label: 'Deposit',
    icon: '→',
    size: 'full',
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
};

export const Loading: Story = {
  args: {
    label: 'Processing',
    icon: '↗',
    loading: true,
  },
};

export const Disabled: Story = {
  args: {
    label: 'Get Early Access',
    icon: '↗',
    disabled: true,
  },
};

export const ConnectWallet: Story = {
  args: {
    label: 'Connect Wallet',
    icon: '🔗',
  },
};

export const Register: Story = {
  args: {
    label: 'Register',
    icon: '→',
  },
};

export const EnterVault: Story = {
  args: {
    label: 'Enter Vault',
    icon: '↗',
  },
};

export const Solid: Story = {
  args: {
    label: 'Connect Wallet',
    variant: 'solid',
  },
};

export const Outlined: Story = {
  args: {
    label: 'Cancel',
    variant: 'outlined',
  },
};

export const SolidFullWidth: Story = {
  args: {
    label: 'Close',
    variant: 'solid',
    size: 'full',
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
};
