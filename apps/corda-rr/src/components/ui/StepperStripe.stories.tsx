import type { Meta, StoryObj } from '@storybook/react';
import { StepperStripe } from '@/components/ui/StepperStripe';

const meta: Meta<typeof StepperStripe> = {
  title: 'UI/StepperStripe',
  component: StepperStripe,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div className='w-[640px] p-8 bg-white dark:bg-surface-primary-panel'>
        <Story />
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof meta>;

export const Deposit_InProgress: Story = {
  args: {
    steps: [
      { label: 'Submitted', state: 'done' },
      { label: 'Confirming', state: 'active', progress: 50, meta: 'Network confirmations: 6/12' },
      { label: 'Completed', state: 'pending' },
    ],
  },
};

export const Redemption_Submitted: Story = {
  args: {
    steps: [
      { label: 'Submitted', state: 'active', progress: 100 },
      { label: 'Confirming', state: 'pending', meta: 'Network confirmations: 0 / 12' },
      { label: 'Completed', state: 'pending' },
    ],
  },
};

export const AllDone: Story = {
  args: {
    steps: [
      { label: 'Submitted', state: 'done' },
      { label: 'Confirming', state: 'done', meta: 'Network confirmations: 12 / 12' },
      { label: 'Completed', state: 'done' },
    ],
  },
};
