import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { FilterDrawer, type FilterValues } from '@/components/portfolio/FilterDrawer';

const meta: Meta<typeof FilterDrawer> = {
  title: 'Organisms/Portfolio/FilterDrawer',
  component: FilterDrawer,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 1100, padding: 24 }} className='bg-surface-warm-white dark:bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof FilterDrawer>;

const initial: FilterValues = {
  vault: 'All Vaults',
  dateRange: 'Last 30 Days',
  amountMin: '',
  amountMax: '',
};

function FilterDrawerOpenDemo() {
  const [values, setValues] = useState(initial);
  return <FilterDrawer open values={values} onChange={setValues} onClear={() => setValues(initial)} />;
}

function FilterDrawerClosedDemo() {
  const [values, setValues] = useState(initial);
  return (
    <div className='text-text-gray dark:text-text-secondary font-display text-body-md'>
      Drawer is hidden when <code>open=false</code>
      <FilterDrawer open={false} values={values} onChange={setValues} onClear={() => setValues(initial)} />
    </div>
  );
}

export const Open: Story = {
  render: () => <FilterDrawerOpenDemo />,
};

export const Closed: Story = {
  render: () => <FilterDrawerClosedDemo />,
};
