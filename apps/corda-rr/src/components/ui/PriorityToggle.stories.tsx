import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { PriorityToggle, type TransactionPriority } from '@/components/ui/PriorityToggle';

const meta: Meta<typeof PriorityToggle> = {
  title: 'Atoms/PriorityToggle',
  component: PriorityToggle,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof PriorityToggle>;

function PriorityDemo({ initial = 'normal' as TransactionPriority }) {
  const [value, setValue] = useState<TransactionPriority>(initial);
  return <PriorityToggle value={value} onChange={setValue} />;
}

export const Default: Story = {
  render: () => <PriorityDemo />,
};
