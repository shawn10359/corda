import type { Meta, StoryObj } from '@storybook/react';
import { Card } from '@/components/ui/Card';

const meta: Meta<typeof Card> = {
  title: 'Molecules/Card',
  component: Card,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof Card>;

export const Elevated: Story = {
  args: {
    variant: 'elevated',
    children: (
      <div>
        <h3 className='font-display font-medium text-body-lg text-text-black dark:text-text-primary'>Strategy Details</h3>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary mt-1'>Fasanara yield strategies backed by off-chain assets.</p>
      </div>
    ),
  },
};

export const Bordered: Story = {
  args: {
    variant: 'bordered',
    children: (
      <div>
        <h3 className='font-display font-medium text-body-lg text-text-black dark:text-text-primary'>Eligibility</h3>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary mt-1'>Accessible to qualified investors.</p>
      </div>
    ),
  },
};

export const Flat: Story = {
  args: {
    variant: 'flat',
    padding: 'sm',
    children: <p className='font-display text-body-md text-text-gray dark:text-text-secondary'>Small flat card.</p>,
  },
};
