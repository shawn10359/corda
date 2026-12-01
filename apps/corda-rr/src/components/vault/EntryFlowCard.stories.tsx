import type { Meta, StoryObj } from '@storybook/react';
import { CheckCircle, AlertTriangle } from 'lucide-react';
import { EntryFlowCard } from '@/components/vault/EntryFlowCard';

const meta: Meta<typeof EntryFlowCard> = {
  title: 'Organisms/Vault/EntryFlowCard',
  component: EntryFlowCard,
  tags: ['autodocs'],
  argTypes: {
    width: {
      control: 'select',
      options: ['sm', 'md'],
    },
    title: { control: 'text' },
    description: { control: 'text' },
  },
  decorators: [
    (Story) => (
      <div className='bg-text-black/40 p-10 flex justify-center'>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof EntryFlowCard>;

export const Default: Story = {
  args: {
    title: 'Invite validated',
    description: 'Access granted. Connect your wallet to continue.',
    icon: (
      <div className='w-12 h-12 rounded-full bg-semantic-success-bg flex items-center justify-center'>
        <CheckCircle className='w-6 h-6 text-semantic-success' />
      </div>
    ),
  },
};

export const Error: Story = {
  args: {
    title: 'Access restricted',
    description: 'Corda is not available in your region. This platform is restricted in certain jurisdictions.',
    icon: (
      <div className='w-12 h-12 rounded-full bg-semantic-error-bg flex items-center justify-center'>
        <AlertTriangle className='w-6 h-6 text-semantic-error' />
      </div>
    ),
  },
};

export const Wide: Story = {
  args: {
    width: 'md',
    title: 'Terms of Service and Privacy Notice',
    description: 'A wider card layout for forms and longer content blocks.',
  },
};
