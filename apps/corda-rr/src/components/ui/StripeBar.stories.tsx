import type { Meta, StoryObj } from '@storybook/react';
import { StripeBar } from '@/components/ui/StripeBar';

const meta: Meta<typeof StripeBar> = {
  title: 'Atoms/StripeBar',
  component: StripeBar,
  tags: ['autodocs'],
  argTypes: {
    progress: { control: { type: 'range', min: 0, max: 1, step: 0.01 } },
    height: { control: { type: 'number', min: 2, max: 24 } },
  },
  decorators: [
    (Story) => (
      <div className='w-[360px] p-4 bg-surface-warm-white dark:bg-surface-base rounded-md'>
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof StripeBar>;

export const Default: Story = {
  args: { progress: 0.6, height: 8 },
};

export const Empty: Story = {
  args: { progress: 0, height: 8 },
};

export const Mid: Story = {
  args: { progress: 0.42, height: 8 },
};

export const Full: Story = {
  args: { progress: 1, height: 8 },
};

export const Thin: Story = {
  args: { progress: 0.5, height: 4 },
};

export const Tall: Story = {
  args: { progress: 0.5, height: 16 },
};
