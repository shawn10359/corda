import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { DropdownButton } from '@/components/ui/DropdownButton';

const meta: Meta<typeof DropdownButton> = {
  title: 'Molecules/DropdownButton',
  component: DropdownButton,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className='p-12 bg-surface-warm-white dark:bg-surface-base'>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof DropdownButton>;

const STATUS_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'completed', label: 'Completed' },
  { value: 'processing', label: 'Processing' },
];

const SORT_OPTIONS = [
  { value: 'latest', label: 'Latest' },
  { value: 'oldest', label: 'Oldest' },
];

const LONG_OPTIONS = [
  { value: 'vault-flagship', label: 'Corda Flagship Vault' },
  { value: 'vault-stable', label: 'Corda Stable Yield' },
  { value: 'vault-credit', label: 'Corda Credit Strategy' },
  { value: 'vault-rwa', label: 'Corda RWA Index' },
  { value: 'vault-treasury', label: 'US Treasuries 2026' },
];

function Demo({ labelPrefix, options, initial }: { labelPrefix: string; options: typeof STATUS_OPTIONS; initial: string }) {
  const [value, setValue] = useState(initial);
  return <DropdownButton labelPrefix={labelPrefix} value={value} options={options} onChange={setValue} />;
}

export const StatusDefault: Story = {
  render: () => <Demo labelPrefix='Status' options={STATUS_OPTIONS} initial='all' />,
};

export const StatusCompleted: Story = {
  render: () => <Demo labelPrefix='Status' options={STATUS_OPTIONS} initial='completed' />,
};

export const SortLatest: Story = {
  render: () => <Demo labelPrefix='Sort' options={SORT_OPTIONS} initial='latest' />,
};

export const LongOptionList: Story = {
  render: () => <Demo labelPrefix='Vault' options={LONG_OPTIONS} initial='vault-flagship' />,
};
