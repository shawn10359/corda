import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Info, RefreshCw, X, XCircle } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export type RetryVariant = 'solid-dark' | 'split-dark';

/** `cancelled` is the investor declining in their wallet: nothing went
 *  wrong, so it gets neutral styling instead of the error treatment. */
export type FailedStepOutcome = 'failed' | 'cancelled';

const iconWrapVariants = cva('w-12 h-12 rounded-full flex items-center justify-center', {
  variants: {
    outcome: {
      failed: 'bg-semantic-error/15',
      cancelled: 'bg-surface-warm-white dark:bg-surface-sublabel',
    },
  },
});

const iconColorVariants = cva('w-7 h-7', {
  variants: {
    outcome: {
      failed: 'text-semantic-error',
      cancelled: 'text-text-gray dark:text-text-secondary',
    },
  },
});

export interface FailedStepProps {
  /** Dialog title for a11y (announced to screen readers; not rendered as heading). */
  title?: string;
  outcome?: FailedStepOutcome;
  /** Centered heading shown under the icon. Defaults per `outcome`. */
  failureHeading?: string;
  /** Body copy shown under the failure heading. */
  message: string;
  retryVariant?: RetryVariant;
  retryLabel?: string;
  cancelLabel?: string;
  onCancel: () => void;
  onRetry: () => void;
}

export function FailedStep({
  title = 'Transaction Failed',
  outcome = 'failed',
  failureHeading = outcome === 'cancelled' ? 'Transaction Cancelled' : 'Transaction Failed',
  message,
  retryVariant = 'solid-dark',
  retryLabel = 'Try Again',
  cancelLabel = outcome === 'cancelled' ? 'Close' : 'Cancel',
  onCancel,
  onRetry,
}: FailedStepProps) {
  const Icon = outcome === 'cancelled' ? Info : XCircle;
  return (
    <div className='px-7 pt-7 pb-6 flex flex-col gap-5'>
      <DialogPrimitive.Title className='sr-only'>{title}</DialogPrimitive.Title>

      <DialogPrimitive.Close asChild>
        <button
          type='button'
          className='absolute top-4 right-4 w-8 h-8 rounded-full bg-surface-warm-white dark:bg-surface-sublabel text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary flex items-center justify-center'
          aria-label='Close'
        >
          <X className='w-4 h-4' />
        </button>
      </DialogPrimitive.Close>

      <div className='flex flex-col items-center gap-2 text-center pt-2'>
        <span className={iconWrapVariants({ outcome })}>
          <Icon className={iconColorVariants({ outcome })} aria-hidden='true' />
        </span>
        <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>{failureHeading}</h2>
        <p className='font-display text-body-md text-text-gray dark:text-text-secondary text-balance max-w-[420px]'>{message}</p>
      </div>

      <div className='flex gap-3 pt-2'>
        <button
          type='button'
          onClick={onCancel}
          className='flex-1 h-11 rounded-md border border-lines-base font-display font-medium text-label-md text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
        >
          {cancelLabel}
        </button>
        <button
          type='button'
          onClick={onRetry}
          className={cn(
            'flex-1 h-11 rounded-md font-display font-medium text-label-md transition-colors',
            'bg-text-black text-white hover:bg-text-charcoal',
            'inline-flex items-center justify-center gap-2'
          )}
        >
          {retryVariant === 'split-dark' ? <RefreshCw className='w-4 h-4' /> : null}
          {retryLabel}
        </button>
      </div>
    </div>
  );
}
