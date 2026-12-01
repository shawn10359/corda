import type { Meta, StoryObj } from '@storybook/react';
import { TableShell } from '@/components/ui/TableShell';
import { TogglePills } from '@/components/ui/TogglePills';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';

const meta: Meta<typeof TableShell> = {
  title: 'Molecules/TableShell',
  component: TableShell,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className='p-8 bg-surface-warm-white dark:bg-surface-base max-w-[900px]'>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof TableShell>;

const ROWS = (
  <>
    <div className='grid grid-cols-[2fr_1.5fr_2fr_1fr] gap-4 px-6 py-3 border-b border-border-subtle bg-white dark:border-lines-base dark:bg-surface-primary-panel'>
      {['Type', 'Amount', 'Date', 'Status'].map((h) => (
        <span key={h} className='font-display text-label-sm text-text-gray dark:text-text-tertiary'>
          {h}
        </span>
      ))}
    </div>
    {Array.from({ length: 3 }).map((_, i) => (
      <div key={i} className='grid grid-cols-[2fr_1.5fr_2fr_1fr] gap-4 px-6 py-3.5 border-b border-border-subtle last:border-b-0 dark:border-lines-base'>
        <span className='font-display text-label-md text-text-black dark:text-text-primary'>Deposit</span>
        <span className='font-display text-label-md text-text-black dark:text-text-primary'>+$500.00</span>
        <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>06/02/2026</span>
        <QuickDetailChip label='Completed' variant='success' size='sm' />
      </div>
    ))}
  </>
);

export const HeaderOnly: Story = {
  args: {
    title: 'Activity',
    headerSlot: (
      <TogglePills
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
    children: ROWS,
  },
};

export const HeaderAndToolbar: Story = {
  args: {
    title: 'Transactions',
    headerSlot: (
      <TogglePills
        options={[
          { label: 'All', value: 'all' },
          { label: 'Deposit', value: 'deposit' },
          { label: 'Redeem', value: 'redeem' },
        ]}
        value='all'
        onChange={() => {}}
        size='sm'
        tone='onDark'
      />
    ),
    toolbarSlot: (
      <div className='flex items-center justify-between font-display text-body-sm text-text-gray dark:text-text-secondary'>
        <span>Toolbar slot — search, dropdowns, export</span>
        <span>10 results</span>
      </div>
    ),
    children: ROWS,
  },
};

export const WithFooter: Story = {
  args: {
    title: 'Past Transactions',
    children: ROWS,
    footerSlot: (
      <button className='w-full text-center py-3 font-display text-label-md text-text-gray hover:text-text-black underline dark:text-text-tertiary dark:hover:text-text-primary'>
        View all
      </button>
    ),
  },
};
