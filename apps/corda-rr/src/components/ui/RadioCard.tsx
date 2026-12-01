import { cn } from '@/lib/utils';

export interface RadioCardOption<TValue extends string = string> {
  id: TValue;
  title: string;
  description?: string;
  /** Sub-line shown when disabled to explain why. */
  disabledReason?: string;
  disabled?: boolean;
}

export interface RadioCardProps<TValue extends string = string> {
  label?: string;
  value: TValue;
  onChange: (value: TValue) => void;
  options: RadioCardOption<TValue>[];
  /** Stack vertically (default) or row of cards. */
  orientation?: 'vertical' | 'horizontal';
  className?: string;
}

export function RadioCard<TValue extends string = string>({ label, value, onChange, options, orientation = 'vertical', className }: RadioCardProps<TValue>) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {label ? <p className='font-display font-medium text-label-sm text-text-charcoal dark:text-text-primary'>{label}</p> : null}
      <div role='radiogroup' aria-label={label} className={cn('flex gap-3', orientation === 'vertical' ? 'flex-col' : 'flex-row')}>
        {options.map((opt) => {
          const isSelected = opt.id === value;
          const isDisabled = !!opt.disabled;
          return (
            <button
              key={opt.id}
              type='button'
              role='radio'
              aria-checked={isSelected}
              disabled={isDisabled}
              onClick={() => !isDisabled && onChange(opt.id)}
              className={cn(
                'flex items-start gap-3 text-left rounded-lg border px-4 py-3 transition-colors',
                'focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2',
                orientation === 'horizontal' && 'flex-1',
                isDisabled && 'cursor-not-allowed bg-surface-warm-white/40 dark:bg-surface-sublabel border-border-subtle dark:border-lines-base opacity-70',
                !isDisabled && isSelected && 'border-brand-orange bg-brand-orange/5 dark:bg-surface-sublabel',
                !isDisabled &&
                  !isSelected &&
                  'border-border-med dark:border-lines-base bg-white dark:bg-surface-primary-panel hover:bg-surface-warm-white dark:hover:bg-surface-sublabel'
              )}
            >
              <RadioBullet selected={isSelected} disabled={isDisabled} />
              <div className='flex flex-col gap-0.5 min-w-0'>
                <span
                  className={cn(
                    'font-display font-medium text-label-md',
                    isDisabled ? 'text-text-gray dark:text-text-secondary' : isSelected ? 'text-brand-orange' : 'text-text-black dark:text-text-primary'
                  )}
                >
                  {opt.title}
                </span>
                {opt.description ? (
                  <span
                    className={cn('font-display text-label-sm', isSelected && !isDisabled ? 'text-brand-orange/80' : 'text-text-gray dark:text-text-secondary')}
                  >
                    {opt.description}
                  </span>
                ) : null}
                {isDisabled && opt.disabledReason ? (
                  <span className='font-display text-label-sm text-text-light-gray dark:text-text-tertiary'>{opt.disabledReason}</span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RadioBullet({ selected, disabled }: { selected: boolean; disabled: boolean }) {
  return (
    <span
      aria-hidden='true'
      className={cn(
        'mt-0.5 inline-flex items-center justify-center w-4 h-4 rounded-full border-2 shrink-0 transition-colors',
        disabled ? 'border-text-light-gray dark:border-text-tertiary' : selected ? 'border-brand-orange' : 'border-text-gray dark:border-text-secondary'
      )}
    >
      {selected && !disabled ? <span className='w-2 h-2 rounded-full bg-brand-orange' /> : null}
    </span>
  );
}
