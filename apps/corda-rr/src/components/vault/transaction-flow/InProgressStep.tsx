import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Copy, ExternalLink, Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { StepperStripe } from '@/components/ui/StepperStripe';
import { SummaryRow, type SummaryRowProps } from '@/components/vault/transaction-flow/SummaryRow';
import { NotificationPrefs } from '@/components/vault/transaction-flow/NotificationPrefs';

export type InProgressStage = 'submitting' | 'confirming';

export interface InProgressStepProps {
  /** Dialog title for a11y (announced to screen readers; not rendered as heading). */
  title: string;
  /** When true, render the StepperStripe progress block at the top
   *  (deposit flow only — redemption skips it). */
  showProgressBar?: boolean;
  stage?: InProgressStage;
  confirmations?: number;
  requiredConfirmations?: number;
  /** Banner shown above the summary rows. */
  bannerText: string;
  bannerIcon?: 'spinner' | 'clock';
  summaryRows: SummaryRowProps[];
  transactionId?: {
    label: string;
    short: string;
    explorerUrl?: string;
  };
  showNotificationPrefs?: boolean;
  notifications?: boolean;
  onNotificationsToggle?: () => void;
  showCopyDetails?: boolean;
  onClose: () => void;
  closeLabel?: string;
}

export function InProgressStep({
  title,
  showProgressBar = false,
  stage,
  confirmations = 0,
  requiredConfirmations = 12,
  bannerText,
  bannerIcon,
  summaryRows,
  transactionId,
  showNotificationPrefs = false,
  notifications = true,
  onNotificationsToggle,
  showCopyDetails = false,
  onClose,
  closeLabel = 'Close',
}: InProgressStepProps) {
  const resolvedIcon = bannerIcon ?? (stage === 'confirming' ? 'clock' : 'spinner');

  const submittedState = stage === 'submitting' ? 'active' : 'done';
  let confirmingState: 'done' | 'active' | 'pending' = 'pending';
  let progress: number | undefined;
  if (stage === 'confirming') {
    confirmingState = confirmations >= requiredConfirmations ? 'done' : 'active';
    if (confirmations < requiredConfirmations) {
      progress = (confirmations / requiredConfirmations) * 100;
    }
  } else if (stage === 'submitting') {
    confirmingState = 'pending';
  }
  const completedState = confirmingState === 'done' ? 'done' : 'pending';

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

      {showProgressBar && stage ? (
        <StepperStripe
          steps={[
            { label: 'Submitted', state: submittedState },
            {
              label: 'Confirming',
              state: confirmingState,
              progress,
              meta: `Network confirmations: ${confirmations} / ${requiredConfirmations}`,
            },
            { label: 'Completed', state: completedState },
          ]}
        />
      ) : (
        <div className='flex justify-center'>
          <span className='w-14 h-14 rounded-full bg-brand-orange/10 dark:bg-surface-sublabel flex items-center justify-center'>
            <Loader2 className='w-6 h-6 text-brand-orange animate-corda-spin' />
          </span>
        </div>
      )}

      <div className='rounded-md bg-surface-warm-white dark:bg-surface-sublabel px-5 py-3.5 flex items-center gap-3'>
        {resolvedIcon === 'spinner' ? (
          <Loader2 className='w-4 h-4 text-brand-orange animate-corda-spin shrink-0' />
        ) : (
          <span className='w-2 h-2 rounded-full bg-brand-orange shrink-0' />
        )}
        <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{bannerText}</span>
      </div>

      <div className='h-px bg-border-subtle dark:bg-lines-base' />

      <div className='flex flex-col'>
        {summaryRows.map((row) => (
          <SummaryRow key={row.label} {...row} />
        ))}
        {transactionId ? (
          <div className='flex items-center justify-between py-3 border-b border-border-subtle dark:border-lines-base last:border-b-0'>
            <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{transactionId.label}</span>
            <div className='flex items-center gap-2'>
              <span className='font-mono text-label-md font-medium text-text-row-value dark:text-text-primary'>{transactionId.short}</span>
              <button
                type='button'
                className='text-text-light-gray dark:text-text-tertiary hover:text-text-dark-gray dark:hover:text-text-secondary transition-colors'
                aria-label='Copy transaction ID'
              >
                <Copy className='w-3.5 h-3.5' />
              </button>
              {transactionId.explorerUrl ? (
                <a
                  href={transactionId.explorerUrl}
                  target='_blank'
                  rel='noopener noreferrer'
                  className='inline-flex items-center gap-1 font-display font-medium text-label-md text-text-black dark:text-text-primary hover:text-brand-orange'
                >
                  View on Solana Explorer
                  <ExternalLink className='w-3.5 h-3.5' />
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {showNotificationPrefs && onNotificationsToggle ? <NotificationPrefs notifications={notifications} onToggle={onNotificationsToggle} /> : null}

      <div className={cn('flex flex-col gap-2 pt-1')}>
        {showCopyDetails ? (
          <button
            type='button'
            className='h-11 w-full rounded-md border border-lines-base font-display font-medium text-label-md text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors inline-flex items-center justify-center gap-2'
          >
            <Copy className='w-4 h-4' />
            Copy Transaction Details
          </button>
        ) : null}
        <button
          type='button'
          onClick={onClose}
          className='h-11 w-full rounded-md bg-text-black text-white font-display font-medium text-label-md hover:bg-text-charcoal transition-colors'
        >
          {closeLabel}
        </button>
      </div>
    </div>
  );
}
