import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, ChevronDown, Download } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SplitButton } from '@/components/ui/SplitButton';

export type ExportScope = 'current' | 'all';

export interface ExportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDownload?: (opts: { scope: ExportScope; dateRange: string; txType: string; status: string; vault: string; txHash: string }) => void;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='font-display font-medium text-label-sm text-text-gray dark:text-text-secondary'>{label}</span>
      {children}
    </div>
  );
}

function Select({ value, onChange, options, ariaLabel }: { value: string; onChange: (v: string) => void; options: readonly string[]; ariaLabel: string }) {
  return (
    <div className='relative'>
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'w-full appearance-none bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md',
          'h-10 pl-3 pr-9 font-display text-label-md text-text-black dark:text-text-primary',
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

const DATE_OPTIONS = ['Last 30 Days', 'Last 7 Days', 'Last 90 Days', 'All Time'] as const;
const TX_TYPE_OPTIONS = ['All Types', 'Deposit', 'Redemption'] as const;
const STATUS_OPTIONS = ['All Statuses', 'Completed', 'Pending'] as const;
const VAULT_OPTIONS = ['All Vaults', 'Corda Flagship Vault'] as const;

export function ExportModal({ open, onOpenChange, onDownload }: ExportModalProps) {
  const [scope, setScope] = useState<ExportScope>('current');
  const [dateRange, setDateRange] = useState<string>(DATE_OPTIONS[0]);
  const [txType, setTxType] = useState<string>(TX_TYPE_OPTIONS[0]);
  const [status, setStatus] = useState<string>(STATUS_OPTIONS[0]);
  const [vault, setVault] = useState<string>(VAULT_OPTIONS[0]);
  const [txHash, setTxHash] = useState('');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-40 animate-corda-overlay-fade' />
        <Dialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-[480px] -translate-x-1/2 -translate-y-1/2',
            'bg-white dark:bg-surface-primary-panel rounded-xl shadow-modal p-7',
            'animate-corda-scale-fade outline-none'
          )}
        >
          {/* Header */}
          <div className='flex items-start justify-between mb-5'>
            <Dialog.Title className='font-display font-medium text-lg text-text-black dark:text-text-primary'>Export Transactions</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type='button'
                aria-label='Close'
                className='text-text-light-gray dark:text-text-tertiary hover:text-text-black dark:hover:text-text-primary transition-colors'
              >
                <X className='w-4 h-4' />
              </button>
            </Dialog.Close>
          </div>

          {/* Scope */}
          <Field label='Scope'>
            <div className='flex items-center gap-5 mt-1'>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='scope'
                  value='current'
                  checked={scope === 'current'}
                  onChange={() => setScope('current')}
                  className='w-3.5 h-3.5 accent-brand-orange'
                />
                <span className='font-display text-label-md text-text-black dark:text-text-primary'>Current view</span>
              </label>
              <label className='flex items-center gap-2 cursor-pointer'>
                <input
                  type='radio'
                  name='scope'
                  value='all'
                  checked={scope === 'all'}
                  onChange={() => setScope('all')}
                  className='w-3.5 h-3.5 accent-brand-orange'
                />
                <span className='font-display text-label-md text-text-black dark:text-text-primary'>All Transactions</span>
              </label>
            </div>
          </Field>

          {/* Date range */}
          <div className='mt-4'>
            <Field label='Date range'>
              <Select ariaLabel='Date range' value={dateRange} onChange={setDateRange} options={DATE_OPTIONS} />
            </Field>
          </div>

          {/* Custom Filters */}
          <div className='mt-6'>
            <h3 className='font-display font-medium text-label-md text-text-black dark:text-text-primary mb-3'>Custom Filters</h3>
            <div className='flex flex-col gap-3'>
              <Field label='Transaction type'>
                <Select ariaLabel='Transaction type' value={txType} onChange={setTxType} options={TX_TYPE_OPTIONS} />
              </Field>
              <Field label='Status'>
                <Select ariaLabel='Status' value={status} onChange={setStatus} options={STATUS_OPTIONS} />
              </Field>
              <Field label='Vault'>
                <Select ariaLabel='Vault' value={vault} onChange={setVault} options={VAULT_OPTIONS} />
              </Field>
              <Field label='Tx Hash / Request ID'>
                <input
                  type='text'
                  aria-label='Transaction hash or request ID'
                  value={txHash}
                  onChange={(e) => setTxHash(e.target.value)}
                  placeholder='Paste transaction hash'
                  className={cn(
                    'w-full bg-white dark:bg-surface-primary-panel border border-border-med dark:border-lines-base rounded-md',
                    'h-10 px-3 font-mono text-body-sm text-text-black dark:text-text-primary',
                    'placeholder:text-text-light-gray dark:placeholder:text-text-tertiary placeholder:font-display',
                    'outline-none focus:border-text-charcoal transition-colors'
                  )}
                />
              </Field>
            </div>
          </div>

          {/* Actions */}
          <div className='flex items-center justify-end gap-3 mt-7'>
            <Dialog.Close asChild>
              <SplitButton label='Cancel' variant='outlined' size='small' />
            </Dialog.Close>
            <SplitButton
              label='Download CSV'
              variant='split'
              size='small'
              icon={<Download className='w-3.5 h-3.5' />}
              onClick={() => {
                onDownload?.({ scope, dateRange, txType, status, vault, txHash });
                onOpenChange(false);
              }}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
