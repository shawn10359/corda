import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { TogglePills } from '@/components/ui/TogglePills';

const meta: Meta<typeof TogglePills> = {
  title: 'Atoms/TogglePills',
  component: TogglePills,
  tags: ['autodocs'],
};

export default meta;
type Story = StoryObj<typeof TogglePills>;

function ToggleDemo(props: React.ComponentProps<typeof TogglePills>) {
  const [value, setValue] = useState(props.value);
  return <TogglePills {...props} value={value} onChange={setValue} />;
}

export const Default: Story = {
  render: () => (
    <ToggleDemo
      options={[
        { label: 'All', value: 'all' },
        { label: 'Deposit', value: 'deposit' },
        { label: 'Redeem', value: 'redeem' },
      ]}
      value='all'
      onChange={() => {}}
      size='md'
    />
  ),
};

export const Small: Story = {
  render: () => (
    <ToggleDemo
      options={[
        { label: 'Yield', value: 'yield' },
        { label: 'TVL', value: 'tvl' },
      ]}
      value='yield'
      onChange={() => {}}
      size='sm'
    />
  ),
};

export const ExtraSmall: Story = {
  render: () => (
    <ToggleDemo
      options={[
        { label: 'D', value: 'D' },
        { label: 'W', value: 'W' },
        { label: 'M', value: 'M' },
        { label: 'Y', value: 'Y' },
        { label: 'All time', value: 'All' },
      ]}
      value='M'
      onChange={() => {}}
      size='xs'
    />
  ),
};

export const OnDark: Story = {
  decorators: [
    (Story) => (
      <div className='bg-text-charcoal p-6 rounded-md'>
        <Story />
      </div>
    ),
  ],
  render: () => (
    <ToggleDemo
      options={[
        { label: 'All', value: 'all' },
        { label: 'Deposit', value: 'deposit' },
        { label: 'Redemptions', value: 'withdrawal' },
      ]}
      value='all'
      onChange={() => {}}
      size='sm'
      tone='onDark'
    />
  ),
};
