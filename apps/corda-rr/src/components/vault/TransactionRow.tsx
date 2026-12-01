import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { QuickDetailChip } from '@/components/ui/QuickDetailChip';
import { formatUsdcAmount } from '@/lib/format';
import { useVault } from '@/components/providers/VaultProvider';
import type { Transaction, PortfolioTransaction } from '@/lib/types';

const STATUS_VARIANT: Record<Transaction['status'], 'success' | 'processing' | 'warning' | 'error'> = {
  confirmed: 'success',
  processing: 'processing',
  pending: 'warning',
  failed: 'error',
};

const STATUS_LABEL: Record<Transaction['status'], string> = {
  confirmed: 'Completed',
  processing: 'Processing',
  pending: 'Pending',
  failed: 'Failed',
};

function formatTimestamp(ts: string): string {
  const date = new Date(ts);
  if (isNaN(date.getTime())) return ts;
  return (
    date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }) + ` (${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })})`
  );
}

export type TransactionRowKind = 'deposit' | 'redeem';
export type TransactionRowStatus = 'success' | 'processing' | 'warning' | 'error';

export interface TransactionRowProps {
  /** Visual kind — affects icon + accent color */
  kind: TransactionRowKind;
  /** Type label, e.g. "Deposit", "Redemption", "Redeem" */
  label: string;
  /** Pre-formatted amount string, e.g. "1,075 USDC" or "+$1,075.00" */
  amount: string;
  /** Pre-formatted date string */
  date: string;
  /** Status chip */
  status: { label: string; variant: TransactionRowStatus };
  /** Show right-side chevron on hover (vault rows). Defaults to false. */
  showChevron?: boolean;
  /** Make the row clickable. */
  onClick?: () => void;
  className?: string;
}

export function TransactionRow({ kind, label, amount, date, status, showChevron = false, onClick, className }: TransactionRowProps) {
  const isDeposit = kind === 'deposit';
  const Element: 'button' | 'div' = onClick ? 'button' : 'div';
  return (
    <Element
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'grid items-center gap-4 px-6 py-3.5 w-full text-left',
        showChevron ? 'grid-cols-[2fr_1.5fr_2fr_1fr_20px]' : 'grid-cols-[2fr_1.5fr_2fr_1fr]',
        'border-b border-border-subtle last:border-b-0',
        'dark:border-lines-base',
        'hover:bg-surface-warm-white/30 dark:hover:bg-surface-popup',
        'transition-colors group',
        onClick && 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/30',
        className
      )}
    >
      {/* Type */}
      <span className='font-display text-label-md text-text-black dark:text-text-primary'>{label}</span>

      {/* Amount */}
      <span className='font-display text-label-md text-text-black dark:text-text-primary'>{amount}</span>

      {/* Date */}
      <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{date}</span>

      {/* Status */}
      <QuickDetailChip label={status.label} variant={status.variant} size='sm' />

      {/* Chevron */}
      {showChevron && <ChevronRight className='w-4 h-4 text-text-light-gray dark:text-text-tertiary' />}
    </Element>
  );
}

/** Adapter for portfolio overview preview table (PortfolioTransaction → TransactionRow). */
export function PortfolioTransactionRow({
  transaction: tx,
  onClick,
  className,
}: {
  transaction: PortfolioTransaction;
  onClick?: (tx: PortfolioTransaction) => void;
  className?: string;
}) {
  const { stablecoinName } = useVault();
  return (
    <TransactionRow
      kind={tx.type === 'deposit' ? 'deposit' : 'redeem'}
      label={tx.type === 'deposit' ? 'Deposit' : 'Redemption'}
      amount={`${formatUsdcAmount(tx.amount)} ${stablecoinName}`}
      date={tx.date}
      status={{
        label: tx.status === 'completed' ? 'Completed' : 'Pending',
        variant: tx.status === 'completed' ? 'success' : 'processing',
      }}
      showChevron
      onClick={onClick ? () => onClick(tx) : undefined}
      className={className}
    />
  );
}

/**
 * Convenience adapter: render a vault `Transaction` row with the canonical
 * vault formatting (stablecoin suffix, full timestamp, hover chevron).
 */
export function VaultTransactionRow({
  transaction: tx,
  onClick,
  className,
}: {
  transaction: Transaction;
  onClick?: (tx: Transaction) => void;
  className?: string;
}) {
  const { stablecoinName } = useVault();
  return (
    <TransactionRow
      kind={tx.type === 'deposit' ? 'deposit' : 'redeem'}
      label={tx.type === 'deposit' ? 'Deposit' : 'Redemption'}
      amount={`${formatUsdcAmount(tx.amount)} ${stablecoinName}`}
      date={formatTimestamp(tx.timestamp)}
      status={{
        label: STATUS_LABEL[tx.status],
        variant: STATUS_VARIANT[tx.status],
      }}
      showChevron
      onClick={onClick ? () => onClick(tx) : undefined}
      className={className}
    />
  );
}
