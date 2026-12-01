import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { SearchInput } from '@/components/ui/SearchInput';

const meta: Meta<typeof SearchInput> = {
  title: 'Atoms/SearchInput',
  component: SearchInput,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 300 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof SearchInput>;

function Controlled({ initial = '', placeholder = 'Search' }: { initial?: string; placeholder?: string }) {
  const [value, setValue] = useState(initial);
  return <SearchInput value={value} onChange={setValue} placeholder={placeholder} />;
}

export const Empty: Story = {
  render: () => <Controlled />,
};

export const WithValue: Story = {
  render: () => <Controlled initial='0x1234' />,
};

export const CustomPlaceholder: Story = {
  render: () => <Controlled placeholder='Search transactions' />,
};
