import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { Pagination } from '@/components/ui/Pagination';

const meta: Meta<typeof Pagination> = {
  title: 'Molecules/Pagination',
  component: Pagination,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 600 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof Pagination>;

function Controlled({ totalItems = 231, pageSize = 10, initial = 1 }: { totalItems?: number; pageSize?: number; initial?: number }) {
  const [page, setPage] = useState(initial);
  const totalPages = Math.ceil(totalItems / pageSize);
  return <Pagination page={page} totalPages={totalPages} totalItems={totalItems} pageSize={pageSize} onPageChange={setPage} />;
}

export const FirstPage: Story = {
  render: () => <Controlled />,
};

export const MiddlePage: Story = {
  render: () => <Controlled initial={5} />,
};

export const SmallSet: Story = {
  render: () => <Controlled totalItems={18} />,
};

export const SinglePage: Story = {
  render: () => <Controlled totalItems={4} />,
};
