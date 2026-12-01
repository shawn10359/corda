import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { RadioCard } from '@/components/ui/RadioCard';

const meta: Meta<typeof RadioCard> = {
  title: 'UI/RadioCard',
  component: RadioCard,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[420px] p-6 bg-white dark:bg-surface-primary-panel'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const RedemptionMethod: Story = {
  render: () => {
    const [v, setV] = useState('standard');
    return (
      <RadioCard
        label='Method'
        value={v}
        onChange={setV}
        options={[
          {
            id: 'standard',
            title: 'Standard',
            description: 'Takes 1-3 business days',
          },
          {
            id: 'instant',
            title: 'Instant',
            disabled: true,
            disabledReason: 'Insufficient instant liquidity. Try a smaller amount.',
          },
        ]}
      />
    );
  },
};

export const Horizontal: Story = {
  render: () => {
    const [v, setV] = useState('a');
    return (
      <RadioCard
        value={v}
        onChange={setV}
        orientation='horizontal'
        options={[
          { id: 'a', title: 'Option A', description: 'Quick description' },
          { id: 'b', title: 'Option B', description: 'Quick description' },
        ]}
      />
    );
  },
};
