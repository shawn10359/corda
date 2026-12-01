import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const chipVariants = cva('inline-flex w-fit items-center gap-1.5 font-display whitespace-nowrap', {
  variants: {
    variant: {
      success: 'bg-semantic-success/10 text-semantic-success dark:bg-status-success/15 dark:text-status-success',
      processing: 'bg-semantic-warning/[0.12] text-semantic-warning dark:bg-status-warning/15 dark:text-status-warning',
      warning: 'bg-semantic-warning/[0.12] text-semantic-warning dark:bg-status-warning/15 dark:text-status-warning',
      error: 'bg-semantic-error-bg text-semantic-error dark:bg-semantic-error/15 dark:text-semantic-error',
      neutral: 'bg-surface-warm-white text-text-gray dark:bg-surface-sublabel dark:text-text-secondary',
      network: 'bg-semantic-success/10 text-semantic-success dark:bg-status-success/15 dark:text-status-success',
    },
    size: {
      sm: 'text-label-sm px-2.5 py-0.5 rounded-round',
      md: 'text-label-md px-3 py-1 rounded-round',
    },
  },
  defaultVariants: {
    variant: 'neutral',
    size: 'md',
  },
});

export interface QuickDetailChipProps extends VariantProps<typeof chipVariants> {
  label: string;
  showDot?: boolean;
  className?: string;
}

export function QuickDetailChip({ label, variant, size, showDot = true, className }: QuickDetailChipProps) {
  return (
    <span className={cn(chipVariants({ variant, size }), className)}>
      {showDot && <span className='w-1.5 h-1.5 rounded-full bg-current' />}
      {label}
    </span>
  );
}
