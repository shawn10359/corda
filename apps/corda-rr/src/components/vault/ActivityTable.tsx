import { useState } from 'react';
import { cn } from '@/lib/utils';
import { TogglePills } from '@/components/ui/TogglePills';
import { TableShell } from '@/components/ui/TableShell';
import { VaultTransactionRow } from '@/components/vault/TransactionRow';
import type { Transaction } from '@/lib/types';

export type ActivityFilterValue = 'all' | 'deposit' | 'withdrawal';

const FILTER_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Deposit', value: 'deposit' },
  { label: 'Redemptions', value: 'withdrawal' },
] as const;

export interface ActivityTableProps {
  title: string;
  transactions: Transaction[];
  viewAllLabel?: string;
  showFilter?: boolean;
  /** Called when the "view all" footer link is clicked. Receives the
   *  table's current filter so the destination can mirror it. */
  onViewAll?: (filter: ActivityFilterValue) => void;
  /** Called when a transaction row is clicked. */
  onRowClick?: (tx: Transaction) => void;
  className?: string;
}

export function ActivityTable({ title, transactions, viewAllLabel = 'View all', showFilter = false, onViewAll, onRowClick, className }: ActivityTableProps) {
  const [activeFilter, setActiveFilter] = useState<ActivityFilterValue>('all');

  const filteredTransactions = activeFilter === 'all' ? transactions : transactions.filter((tx) => tx.type === activeFilter);

  return (
    <TableShell
      className={className}
      title={title}
      headerSlot={
        showFilter ? (
          <TogglePills options={FILTER_OPTIONS} value={activeFilter} onChange={(v) => setActiveFilter(v as ActivityFilterValue)} size='sm' tone='default' />
        ) : undefined
      }
      footerSlot={
        <button
          type='button'
          onClick={() => onViewAll?.(activeFilter)}
          className={cn(
            'w-full text-center py-3',
            'font-display text-label-md text-text-gray hover:text-text-black underline',
            'dark:text-text-tertiary dark:hover:text-text-primary',
            'transition-colors'
          )}
        >
          {viewAllLabel}
        </button>
      }
    >
      {/* Column headers */}
      <div
        className={cn(
          'grid grid-cols-[2fr_1.5fr_2fr_1fr_20px] items-center gap-4 px-6 py-3',
          'border-b border-border-subtle bg-white',
          'dark:border-lines-base dark:bg-surface-sublabel'
        )}
      >
        {['Type', 'Amount', 'Date', 'Status', ''].map((col) => (
          <span key={col || 'chevron'} className='font-display text-label-sm text-text-gray dark:text-text-tertiary'>
            {col}
          </span>
        ))}
      </div>

      {/* Rows */}
      {filteredTransactions.length === 0 ? (
        <div className='px-6 py-8 text-center'>
          <p className='font-display text-body-md text-text-gray dark:text-text-tertiary'>No transactions found.</p>
        </div>
      ) : (
        filteredTransactions.map((tx) => <VaultTransactionRow key={tx.id} transaction={tx} onClick={onRowClick} />)
      )}
    </TableShell>
  );
}
