import { useMemo, useState } from 'react';
import { Download, SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SearchInput } from '@/components/ui/SearchInput';
import { Pagination } from '@/components/ui/Pagination';
import { SplitButton } from '@/components/ui/SplitButton';
import { TogglePills } from '@/components/ui/TogglePills';
import { DropdownButton } from '@/components/ui/DropdownButton';
import { useVault } from '@/components/providers/VaultProvider';
import { TableShell } from '@/components/ui/TableShell';
import { TransactionRow } from '@/components/vault/TransactionRow';
import { FilterDrawer, type FilterValues } from '@/components/portfolio/FilterDrawer';
import { ExportModal } from '@/components/portfolio/ExportModal';
import { formatUsdcAmount, formatVTokenAmount } from '@/lib/format';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';
import type { PortfolioTransaction } from '@/lib/types';
import { VAULT } from '@/lib/mock-data';

export type TabFilter = 'all' | 'deposit' | 'redeem';
export type StatusFilter = 'all' | 'completed' | 'processing';
type SortOrder = 'latest' | 'oldest';

const PAGE_SIZE = 10;

const STATUS_VARIANT: Record<PortfolioTransaction['status'], 'success' | 'processing'> = {
  completed: 'success',
  processing: 'processing',
};

const STATUS_LABEL: Record<PortfolioTransaction['status'], string> = {
  completed: 'Completed',
  processing: 'Pending',
};

const KIND_LABEL: Record<PortfolioTransaction['type'], string> = {
  deposit: 'Deposit',
  redeem: 'Redeem',
};

const TAB_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Deposit', value: 'deposit' },
  { label: 'Redeem', value: 'redeem' },
] as const;

const STATUS_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'completed', label: 'Completed' },
  { value: 'processing', label: 'Pending' },
] as const;

const SORT_OPTIONS = [
  { value: 'latest', label: 'Latest' },
  { value: 'oldest', label: 'Oldest' },
] as const;

function formatSignedAmount(tx: PortfolioTransaction): string {
  const sign = tx.type === 'deposit' ? '+' : '-';
  return `${sign}$${formatUsdcAmount(tx.amount)}`;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(rows: PortfolioTransaction[]): string {
  const header = ['Date', 'Type', 'Amount (USD)', 'Status'];
  const body = rows.map((tx) => [tx.date, KIND_LABEL[tx.type], (tx.type === 'deposit' ? tx.amount : -tx.amount).toFixed(2), STATUS_LABEL[tx.status]]);
  return [header, ...body].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([`﻿${csv}`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface PortfolioTransactionTableProps {
  transactions: PortfolioTransaction[];
  /** Initial tab filter — one-way from URL, not kept in sync after mount. */
  initialTab?: TabFilter;
  /** Initial status filter — one-way from URL, not kept in sync after mount. */
  initialStatus?: StatusFilter;
  /** Called when a row is clicked. */
  onRowClick?: (tx: PortfolioTransaction) => void;
  className?: string;
}

export function PortfolioTransactionTable({ transactions, initialTab = 'all', initialStatus = 'all', onRowClick, className }: PortfolioTransactionTableProps) {
  const { vtokenName, stablecoinName } = useVault();
  const [tab, setTab] = useState<TabFilter>(initialTab);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatus);
  const [sortOrder, setSortOrder] = useState<SortOrder>('latest');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [filters, setFilters] = useState<FilterValues>({
    vault: 'All Vaults',
    dateRange: 'Last 30 Days',
    amountMin: '',
    amountMax: '',
  });

  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = transactions.filter((tx) => {
      if (tab !== 'all' && tx.type !== tab) return false;
      if (statusFilter !== 'all' && tx.status !== statusFilter) return false;
      if (!q) return true;
      const amountStr = tx.amount.toString();
      const typeStr = tx.type === 'deposit' ? 'deposit' : 'redeem redemption';
      return amountStr.includes(q) || typeStr.includes(q);
    });
    return [...filtered].sort((a, b) => {
      const aTime = new Date(a.timestamp).getTime();
      const bTime = new Date(b.timestamp).getTime();
      return sortOrder === 'latest' ? bTime - aTime : aTime - bTime;
    });
  }, [transactions, tab, statusFilter, search, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = filteredAndSorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const handleTabChange = (next: string) => {
    setTab(next as TabFilter);
    setPage(1);
  };

  return (
    <div id='transactions' className={cn('flex flex-col gap-4 scroll-mt-24', className)}>
      <TableShell
        title='Transactions'
        headerSlot={<TogglePills options={TAB_OPTIONS} value={tab} onChange={handleTabChange} size='sm' tone='onDark' />}
        toolbarSlot={
          <div className='flex items-center gap-2.5 flex-wrap'>
            <SearchInput
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
              placeholder='Search'
              className='w-[260px]'
            />
            <DropdownButton
              labelPrefix='Status'
              value={statusFilter}
              options={STATUS_OPTIONS}
              onChange={(v) => {
                setStatusFilter(v as StatusFilter);
                setPage(1);
              }}
              ariaLabel='Status filter'
            />
            <DropdownButton labelPrefix='Sort' value={sortOrder} options={SORT_OPTIONS} onChange={(v) => setSortOrder(v as SortOrder)} ariaLabel='Sort order' />
            <button
              type='button'
              onClick={() => setFiltersOpen((v) => !v)}
              aria-label='Toggle filters'
              aria-expanded={filtersOpen}
              className={cn(
                'inline-flex items-center justify-center w-9 h-9 rounded-md border transition-colors',
                filtersOpen
                  ? 'bg-text-charcoal border-text-charcoal text-white'
                  : 'bg-white dark:bg-surface-primary-panel border-border-med dark:border-lines-base text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel'
              )}
            >
              <SlidersHorizontal className='w-3.5 h-3.5' />
            </button>
            <SplitButton
              label='Export'
              variant='split'
              size='small'
              icon={<Download className='w-3.5 h-3.5' />}
              onClick={() => setExportOpen(true)}
              className='ml-auto'
            />
          </div>
        }
        filterDrawer={
          <FilterDrawer
            open={filtersOpen}
            values={filters}
            onChange={setFilters}
            onClear={() =>
              setFilters({
                vault: 'All Vaults',
                dateRange: 'Last 30 Days',
                amountMin: '',
                amountMax: '',
              })
            }
          />
        }
      >
        {/* Column headers — vary by active tab per Figma 1476:49992 */}
        {tab === 'all' && (
          <div className='grid grid-cols-[1.5fr_2fr_1.5fr_1.2fr_2fr_1.5fr_1fr] gap-4 px-6 py-3 bg-surface-warm-white/60 dark:bg-surface-sublabel border-b border-border-subtle dark:border-lines-base'>
            {['Type', 'Vault', `${vtokenName} Amount`, `${vtokenName} price`, 'Transaction ID', 'Date', 'Status'].map((h) => (
              <span key={h} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
                {h}
              </span>
            ))}
          </div>
        )}
        {tab === 'deposit' && (
          <div className='grid grid-cols-[2fr_1.5fr_1.5fr_1fr_1.5fr_1.5fr_1fr] gap-4 px-6 py-3 bg-surface-warm-white/60 dark:bg-surface-sublabel border-b border-border-subtle dark:border-lines-base'>
            {['Vault', `Amount (${stablecoinName})`, `${vtokenName} Received`, 'NAV Rate', 'Requested Date', 'Settled Date', 'Status'].map((h) => (
              <span key={h} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
                {h}
              </span>
            ))}
          </div>
        )}
        {tab === 'redeem' && (
          <div className='grid grid-cols-[2fr_1.5fr_1fr_1fr_1.5fr_1.5fr_1fr] gap-4 px-6 py-3 bg-surface-warm-white/60 dark:bg-surface-sublabel border-b border-border-subtle dark:border-lines-base'>
            {['Vault', `Amount (${stablecoinName})`, `Fees (${stablecoinName})`, 'NAV Rate', 'Requested Date', 'Settled Date', 'Status'].map((h) => (
              <span key={h} className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
                {h}
              </span>
            ))}
          </div>
        )}

        {/* Rows */}
        {visible.length === 0 ? (
          <div className='px-6 py-12 text-center'>
            <p className='font-display text-sm text-text-gray dark:text-text-secondary'>No transactions match your filters.</p>
          </div>
        ) : (
          visible.map((tx) => {
            const statusChip = <QuickDetailChip label={STATUS_LABEL[tx.status]} variant={tx.status === 'completed' ? 'success' : 'processing'} />;
            if (tab === 'all') {
              return (
                <div
                  key={tx.id}
                  onClick={onRowClick ? () => onRowClick(tx) : undefined}
                  className={cn(
                    'grid grid-cols-[1.5fr_2fr_1.5fr_1.2fr_2fr_1.5fr_1fr] gap-4 px-6 py-3.5 border-b border-border-subtle dark:border-lines-base last:border-b-0',
                    'font-display text-body-md text-text-dark-gray dark:text-text-primary',
                    onRowClick && 'cursor-pointer hover:bg-surface-warm-white/50 dark:hover:bg-surface-sublabel transition-colors'
                  )}
                >
                  <span className='font-medium'>{KIND_LABEL[tx.type]}</span>
                  <span className='truncate'>{tx.vault ?? VAULT.name}</span>
                  <span>{tx.vtokenAmount != null ? formatVTokenAmount(tx.vtokenAmount) : '—'}</span>
                  <span>{tx.vtokenPrice != null ? `$${tx.vtokenPrice.toFixed(3)}` : '—'}</span>
                  <span className='truncate font-mono text-body-sm'>{tx.id}</span>
                  <span>{tx.date}</span>
                  <span>{statusChip}</span>
                </div>
              );
            }
            if (tab === 'deposit') {
              return (
                <div
                  key={tx.id}
                  onClick={onRowClick ? () => onRowClick(tx) : undefined}
                  className={cn(
                    'grid grid-cols-[2fr_1.5fr_1.5fr_1fr_1.5fr_1.5fr_1fr] gap-4 px-6 py-3.5 border-b border-border-subtle dark:border-lines-base last:border-b-0',
                    'font-display text-body-md text-text-dark-gray dark:text-text-primary',
                    onRowClick && 'cursor-pointer hover:bg-surface-warm-white/50 dark:hover:bg-surface-sublabel transition-colors'
                  )}
                >
                  <span className='truncate'>{tx.vault ?? VAULT.name}</span>
                  <span>${formatUsdcAmount(tx.amount)}</span>
                  <span>{tx.vtokenAmount != null ? formatVTokenAmount(tx.vtokenAmount) : '—'}</span>
                  <span>{tx.navRate != null ? tx.navRate.toFixed(3) : '—'}</span>
                  <span>{tx.requestedDate ?? tx.date}</span>
                  <span>{tx.settledDate ?? '—'}</span>
                  <span>{statusChip}</span>
                </div>
              );
            }
            // redeem
            return (
              <div
                key={tx.id}
                onClick={onRowClick ? () => onRowClick(tx) : undefined}
                className={cn(
                  'grid grid-cols-[2fr_1.5fr_1fr_1fr_1.5fr_1.5fr_1fr] gap-4 px-6 py-3.5 border-b border-border-subtle dark:border-lines-base last:border-b-0',
                  'font-display text-body-md text-text-dark-gray dark:text-text-primary',
                  onRowClick && 'cursor-pointer hover:bg-surface-warm-white/50 dark:hover:bg-surface-sublabel transition-colors'
                )}
              >
                <span className='truncate'>{tx.vault ?? VAULT.name}</span>
                <span>${formatUsdcAmount(tx.amount)}</span>
                <span>{tx.fees != null ? `$${tx.fees.toFixed(2)}` : '—'}</span>
                <span>{tx.navRate != null ? tx.navRate.toFixed(3) : '—'}</span>
                <span>{tx.requestedDate ?? tx.date}</span>
                <span>{tx.settledDate ?? '—'}</span>
                <span>{statusChip}</span>
              </div>
            );
          })
        )}
      </TableShell>

      {/* Pagination */}
      <Pagination page={safePage} totalPages={totalPages} totalItems={filteredAndSorted.length} pageSize={PAGE_SIZE} onPageChange={setPage} className='mt-2' />

      {/* Export modal */}
      <ExportModal
        open={exportOpen}
        onOpenChange={setExportOpen}
        onDownload={({ scope, txType, status: statusOpt }) => {
          const sourceRows = scope === 'current' ? filteredAndSorted : transactions;
          const rows = sourceRows.filter((tx) => {
            if (txType === 'Deposit' && tx.type !== 'deposit') return false;
            if (txType === 'Redemption' && tx.type !== 'redeem') return false;
            if (statusOpt === 'Completed' && tx.status !== 'completed') return false;
            if (statusOpt === 'Pending' && tx.status !== 'processing') return false;
            return true;
          });
          const stamp = new Date().toISOString().slice(0, 10);
          downloadCsv(`corda-transactions-${stamp}.csv`, buildCsv(rows));
        }}
      />
    </div>
  );
}
