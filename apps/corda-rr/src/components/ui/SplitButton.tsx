import { useState, type ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/* ══════════════════════════════════════════════════════════════
   SplitButton
   ------------------------------------------------------------
   The reference Corda CTA. Supports three visual variants:

     "split"    — dark label + orange icon section (default)
     "solid"    — full dark, no icon section
     "outlined" — white background, dark border

   This is the only button primitive in the project. Reach for
   it instead of styling a raw <button> by hand.

   Pattern: typed props interface, CVA variants, cn() for
   conditional classes, Tailwind-only styling (no inline styles).
   ══════════════════════════════════════════════════════════════ */

export type SplitButtonVariant = 'split' | 'solid' | 'outlined';

const labelVariants = cva('font-display font-medium flex items-center justify-center gap-2 transition-colors duration-150', {
  variants: {
    size: {
      small: 'px-[18px] py-[9px] text-sm',
      normal: 'px-6 py-[13px] text-md',
      full: 'px-6 py-[13px] text-md flex-1',
    },
  },
  defaultVariants: {
    size: 'normal',
  },
});

const iconVariants = cva('text-white flex items-center justify-center transition-colors duration-150', {
  variants: {
    size: {
      small: 'px-3 py-[9px] text-sm',
      normal: 'px-4 py-[13px] text-base',
      full: 'px-4 py-[13px] text-base',
    },
  },
  defaultVariants: {
    size: 'normal',
  },
});

export interface SplitButtonProps extends VariantProps<typeof labelVariants> {
  label: string;
  variant?: SplitButtonVariant;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  leadingIcon?: ReactNode;
  type?: 'button' | 'submit';
  className?: string;
  ariaLabel?: string;
}

export function SplitButton({
  label,
  variant = 'split',
  onClick,
  disabled = false,
  loading = false,
  size = 'normal',
  icon = '↗',
  leadingIcon,
  type = 'button',
  className,
  ariaLabel,
}: SplitButtonProps) {
  const [pressed, setPressed] = useState(false);
  const isOutlined = variant === 'outlined';
  const showIconSection = variant === 'split';

  const labelTone = isOutlined ? 'text-text-charcoal dark:text-text-primary' : 'text-white';

  const labelBg = isOutlined
    ? disabled
      ? 'bg-white dark:bg-surface-primary-panel'
      : pressed
        ? 'bg-surface-warm-white dark:bg-surface-sublabel'
        : 'bg-white dark:bg-surface-primary-panel hover:bg-surface-warm-white dark:hover:bg-surface-sublabel'
    : disabled
      ? 'bg-text-gray'
      : pressed
        ? 'bg-text-charcoal-hover'
        : 'bg-text-charcoal hover:bg-text-charcoal-hover';

  return (
    <button
      type={type}
      className={cn(
        'inline-flex items-stretch rounded-md overflow-hidden cursor-pointer',
        'transition-all duration-150',
        'hover:shadow-md',
        'focus-visible:outline-2 focus-visible:outline-brand-orange focus-visible:outline-offset-2',
        isOutlined ? 'border border-border-med dark:border-lines-base' : 'border-none',
        pressed && 'scale-[0.98]',
        disabled && 'opacity-50 cursor-default hover:shadow-none',
        size === 'full' && 'w-full',
        className
      )}
      onClick={onClick}
      disabled={disabled || loading}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      onMouseLeave={() => setPressed(false)}
      aria-label={ariaLabel ?? label}
      aria-busy={loading || undefined}
    >
      <span className={cn(labelVariants({ size }), labelTone, labelBg)}>
        {loading && (
          <span
            className={cn(
              'w-3.5 h-3.5 border-2 rounded-full animate-corda-spin',
              isOutlined ? 'border-text-charcoal/30 border-t-text-charcoal' : 'border-white/30 border-t-white'
            )}
            aria-hidden='true'
          />
        )}
        {leadingIcon}
        {label}
      </span>
      {showIconSection && (
        <span
          className={cn(
            iconVariants({ size }),
            disabled ? 'bg-brand-orange/50' : pressed ? 'bg-brand-orange-pressed' : 'bg-brand-orange hover:bg-brand-orange-hover'
          )}
          aria-hidden='true'
        >
          {icon}
        </span>
      )}
    </button>
  );
}
