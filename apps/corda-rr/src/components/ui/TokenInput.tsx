import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const inputVariants = cva(
  cn(
    'w-full bg-surface-warm-white dark:bg-surface-sublabel border rounded-lg',
    'px-4 py-4 pr-24 font-display font-medium text-heading-sm text-text-black dark:text-text-primary',
    'placeholder:text-text-light-gray dark:placeholder:text-text-tertiary',
    'focus:outline-none focus:border-brand-orange/30 focus:ring-1 focus:ring-brand-orange/30',
    'disabled:opacity-50 disabled:cursor-not-allowed'
  ),
  {
    variants: {
      state: {
        idle: 'border-border-med dark:border-lines-base',
        invalid: 'border-semantic-error',
      },
    },
    defaultVariants: {
      state: 'idle',
    },
  }
);

export interface TokenInputProps extends Omit<VariantProps<typeof inputVariants>, 'state'> {
  value: string;
  onChange: (value: string) => void;
  label: string;
  balance?: string;
  onMaxClick?: () => void;
  tokenName?: string;
  tokenIcon?: React.ReactNode;
  error?: string | null;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function TokenInput({
  value,
  onChange,
  label,
  balance,
  onMaxClick,
  tokenName = 'USDC',
  tokenIcon,
  error,
  placeholder = '0.00',
  disabled = false,
  className,
}: TokenInputProps) {
  const state = error ? 'invalid' : 'idle';

  return (
    <div className={cn('space-y-1.5', className)}>
      <div className='flex items-center justify-between'>
        <label className='font-display font-medium text-label-sm text-text-charcoal dark:text-text-primary'>{label}</label>
        {(balance || onMaxClick) && (
          <div className='flex items-center gap-2'>
            {balance && <span className='font-display text-label-sm text-text-gray dark:text-text-secondary'>{balance}</span>}
            {onMaxClick && (
              <button
                onClick={onMaxClick}
                type='button'
                className='font-display font-medium text-label-sm text-brand-orange hover:text-brand-orange-hover transition-colors'
              >
                Max
              </button>
            )}
          </div>
        )}
      </div>
      <div className='relative'>
        <input
          type='text'
          inputMode='decimal'
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/[^0-9.,]/g, ''))}
          disabled={disabled}
          className={inputVariants({ state })}
          aria-label={label}
          aria-invalid={!!error}
        />
        <div className='absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5'>
          {tokenIcon ?? <img src='/icons/usdc.png' alt='USDC' width={20} height={20} />}
          <span className='font-display font-medium text-label-md text-text-gray dark:text-text-secondary'>{tokenName}</span>
        </div>
      </div>
      {error && (
        <p className='font-display text-label-md font-medium text-semantic-error dark:text-semantic-error mt-1' role='alert'>
          {error}
        </p>
      )}
    </div>
  );
}
