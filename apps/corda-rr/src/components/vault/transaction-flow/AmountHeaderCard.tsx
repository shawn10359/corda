import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface AmountHeaderCardProps {
  /** Small label above the amount, e.g. "Deposit Amount". */
  label: string;
  /** Pre-formatted amount string, e.g. "10,043.23". */
  amount: string;
  /** Token icon shown to the left of the amount. Omit when using `unit`. */
  tokenIcon?: ReactNode;
  /** Unit label shown inline after the amount (e.g. "USDC"). */
  unit?: string;
  /** Sub-line under the amount, e.g. "You receive ≈ 9,308.83 USDC". */
  receiveText?: string;
  /** Vault name shown in a pill in the bottom row (review step). */
  vaultName?: string;
  /** Balance text shown on the right of the vault pill (e.g. "Bal: 10,000.00 USDC"). */
  balanceText?: string;
  /** When true, drops the card tint and renders inline. */
  flat?: boolean;
  className?: string;
}

export function AmountHeaderCard({ label, amount, tokenIcon, unit, receiveText, vaultName, balanceText, flat = false, className }: AmountHeaderCardProps) {
  return (
    <div className={cn(flat ? 'py-2' : 'bg-surface-warm-white dark:bg-surface-sublabel rounded-xl px-5 py-4', className)}>
      <p className='font-display text-label-sm text-text-light-gray dark:text-text-tertiary mb-2'>{label}</p>

      {/* Amount row */}
      <div className='flex items-baseline gap-2'>
        {tokenIcon && <span className='shrink-0 inline-flex items-center justify-center'>{tokenIcon}</span>}
        <span className='font-display font-medium text-heading-lg text-text-black dark:text-text-primary leading-none'>{amount}</span>
        {unit && <span className='font-display font-medium text-body-lg text-text-gray dark:text-text-secondary leading-none'>{unit}</span>}
      </div>

      {/* Vault pill + balance row */}
      {(vaultName || balanceText) && (
        <div className='flex items-center justify-between mt-3 gap-2'>
          {vaultName && (
            <span className='inline-flex items-center gap-1.5 h-7 pl-1.5 pr-3 rounded-round bg-black/20 dark:bg-surface-popup'>
              <img src='/icons/vault-icon.svg' alt='' className='w-5 h-5' />
              <span className='font-display text-label-sm text-text-black dark:text-text-secondary truncate max-w-[180px]'>{vaultName}</span>
            </span>
          )}
          {balanceText && <span className='font-display text-label-sm text-text-gray dark:text-text-secondary ml-auto whitespace-nowrap'>{balanceText}</span>}
        </div>
      )}

      {receiveText && <p className='font-display text-label-sm text-text-gray dark:text-text-secondary mt-2'>{receiveText}</p>}
    </div>
  );
}
