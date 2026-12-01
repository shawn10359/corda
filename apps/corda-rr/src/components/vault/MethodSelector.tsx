import { Info } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/* ─── Card variant styles (used in redeem mode) ─── */
const cardVariants = cva(
  cn(
    'flex-1 text-left rounded-lg border px-4 py-3 transition-colors cursor-pointer',
    'focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2'
  ),
  {
    variants: {
      state: {
        active: 'border-brand-orange bg-brand-orange/5 dark:bg-surface-sublabel hover:bg-brand-orange/10 dark:hover:bg-surface-sublabel',
        inactive: 'border-border-med dark:border-lines-base bg-white dark:bg-surface-primary-panel hover:bg-surface-warm-white dark:hover:bg-surface-sublabel',
        disabled: 'border-border-subtle dark:border-lines-base bg-surface-warm-white/40 dark:bg-surface-sublabel cursor-not-allowed opacity-60',
      },
    },
    defaultVariants: { state: 'inactive' },
  }
);

const titleVariants = cva('font-display font-medium text-label-md', {
  variants: {
    state: {
      active: 'text-brand-orange',
      inactive: 'text-text-black dark:text-text-primary',
      disabled: 'text-text-gray dark:text-text-secondary',
    },
  },
});

const subtitleVariants = cva('font-display text-label-sm mt-1 whitespace-pre-line', {
  variants: {
    state: {
      active: 'text-brand-orange/80',
      inactive: 'text-text-gray dark:text-text-secondary',
      disabled: 'text-text-light-gray dark:text-text-tertiary',
    },
  },
});

export interface MethodOption<TValue extends string = string> {
  id: TValue;
  title: string;
  subtitle?: string;
  /** Show an info icon next to the subtitle (radio variant). */
  subtitleInfo?: boolean;
  disabled?: boolean;
}

export interface MethodSelectorProps<TValue extends string = string> {
  label?: string;
  value: TValue;
  onChange: (value: TValue) => void;
  options: MethodOption<TValue>[];
  /** "card" = side-by-side cards (default). "radio" = vertical radio list. */
  variant?: 'card' | 'radio';
  className?: string;
}

export function MethodSelector<TValue extends string = string>({ label, value, onChange, options, variant = 'card', className }: MethodSelectorProps<TValue>) {
  if (variant === 'radio') {
    return (
      <div className={cn('flex flex-col gap-2', className)} role='radiogroup' aria-label={label}>
        {options.map((option) => {
          const isSelected = option.id === value;

          return (
            <button
              key={option.id}
              type='button'
              role='radio'
              aria-checked={isSelected}
              disabled={option.disabled}
              onClick={() => !option.disabled && onChange(option.id)}
              className={cn(
                'flex items-start gap-3 px-4 py-3 rounded-lg border w-full text-left transition-colors',
                'focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2',
                isSelected ? 'border-brand-orange' : 'border-lines-base',
                option.disabled && 'opacity-60 cursor-not-allowed'
              )}
            >
              {/* Radio circle */}
              <span
                className={cn(
                  'mt-0.5 w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors',
                  isSelected ? 'border-brand-orange' : 'border-text-tertiary dark:border-text-secondary'
                )}
              >
                {isSelected && <span className='w-2.5 h-2.5 rounded-full bg-brand-orange' />}
              </span>

              {/* Text */}
              <div className='flex-1 min-w-0'>
                <div
                  className={cn(
                    'font-display font-medium text-label-md',
                    isSelected ? 'text-text-black dark:text-text-primary' : 'text-text-gray dark:text-text-secondary'
                  )}
                >
                  {option.title}
                </div>
                {option.subtitle && (
                  <div className='flex items-center gap-1 font-display text-body-sm text-text-tertiary mt-0.5'>
                    <span>{option.subtitle}</span>
                    {option.subtitleInfo && <Info className='w-3.5 h-3.5 shrink-0' />}
                  </div>
                )}
              </div>

              {/* Right-side info icon */}
              <Info className='w-3.5 h-3.5 text-text-tertiary shrink-0 mt-0.5' />
            </button>
          );
        })}
      </div>
    );
  }

  /* ─── Default: card variant ─── */
  return (
    <div className={cn('space-y-2', className)}>
      {label && <p className='font-display font-medium text-label-sm text-text-charcoal dark:text-text-primary'>{label}</p>}
      <div className='flex gap-3' role='radiogroup' aria-label={label}>
        {options.map((option) => {
          const state: 'active' | 'inactive' | 'disabled' = option.disabled ? 'disabled' : option.id === value ? 'active' : 'inactive';

          return (
            <button
              key={option.id}
              type='button'
              role='radio'
              aria-checked={option.id === value}
              disabled={option.disabled}
              onClick={() => !option.disabled && onChange(option.id)}
              className={cardVariants({ state })}
            >
              <div className={titleVariants({ state })}>{option.title}</div>
              {option.subtitle && <div className={subtitleVariants({ state })}>{option.subtitle}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
