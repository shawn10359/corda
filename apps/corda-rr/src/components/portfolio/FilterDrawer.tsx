import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface FilterValues {
  vault: string;
  dateRange: string;
  amountMin: string;
  amountMax: string;
}

export interface FilterDrawerProps {
  open: boolean;
  values: FilterValues;
  onChange: (next: FilterValues) => void;
  onClear: () => void;
  className?: string;
}

const VAULT_OPTIONS = ['All Vaults', 'Corda Flagship Vault'] as const;
const DATE_OPTIONS = ['Last 30 Days', 'Last 7 Days', 'Last 90 Days', 'All Time'] as const;

function Select({ value, onChange, options, ariaLabel }: { value: string; onChange: (v: string) => void; options: readonly string[]; ariaLabel: string }) {
  return (
    <div className='relative flex-1 min-w-0'>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'w-full appearance-none bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md',
          'h-9 pl-3 pr-8 font-display text-label-md text-text-black dark:text-text-primary',
          'outline-none focus:border-text-charcoal transition-colors'
        )}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
      <ChevronDown className='absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-light-gray dark:text-text-tertiary pointer-events-none' />
    </div>
  );
}

function Input({ value, onChange, placeholder, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder: string; ariaLabel: string }) {
  return (
    <input
      type='text'
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={cn(
        'flex-1 min-w-0 bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md',
        'h-9 px-3 font-display text-label-md text-text-black dark:text-text-primary placeholder:text-text-light-gray dark:placeholder:text-text-tertiary',
        'outline-none focus:border-text-charcoal transition-colors'
      )}
    />
  );
}

export function FilterDrawer({ open, values, onChange, onClear, className }: FilterDrawerProps) {
  if (!open) return null;

  return (
    <div
      className={cn(
        'bg-surface-warm-white dark:bg-surface-base border-b border-border-subtle dark:border-lines-base px-6 py-3',
        'flex items-center gap-3',
        className
      )}
    >
      <Select ariaLabel='Vault filter' value={values.vault} onChange={(v) => onChange({ ...values, vault: v })} options={VAULT_OPTIONS} />
      <Select ariaLabel='Date range filter' value={values.dateRange} onChange={(v) => onChange({ ...values, dateRange: v })} options={DATE_OPTIONS} />
      <Input ariaLabel='Minimum amount' value={values.amountMin} onChange={(v) => onChange({ ...values, amountMin: v })} placeholder='Amount Min' />
      <Input ariaLabel='Maximum amount' value={values.amountMax} onChange={(v) => onChange({ ...values, amountMax: v })} placeholder='Max' />
      <button
        type='button'
        onClick={onClear}
        className={cn(
          'shrink-0 inline-flex items-center justify-center',
          'h-9 px-3 rounded-md bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base',
          'font-display font-medium text-label-md text-text-black dark:text-text-primary',
          'hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
        )}
      >
        Clear
      </button>
    </div>
  );
}
