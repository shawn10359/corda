import { X, ArrowRight, CheckCircle, AlertTriangle, Info, Loader2, ExternalLink } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { solanaExplorerTransactionUrl } from '@/lib/solana-explorer';
import { APPROVAL_TIMED_OUT_TITLE, USER_CANCELLED_MESSAGE, WALLET_APPROVAL_PROMPT, approvalTimedOutMessage } from '@/lib/transaction-error';

/** `cancelled` is the investor declining in their wallet; `expired` is the
 *  blockhash running out before they approved; `failed` is everything else
 *  that stopped the deposit. */
export type ToastStatus = 'submitting' | 'confirming' | 'confirmed' | 'failed' | 'expired' | 'cancelled';

const iconWrapVariants = cva('w-10 h-10 rounded-full flex items-center justify-center shrink-0', {
  variants: {
    status: {
      submitting: 'bg-brand-orange/10 dark:bg-surface-sublabel',
      confirming: 'bg-brand-orange/10 dark:bg-surface-sublabel',
      confirmed: 'bg-semantic-success/10 dark:bg-surface-sublabel',
      failed: 'bg-brand-orange/10 dark:bg-surface-sublabel',
      expired: 'bg-brand-orange/10 dark:bg-surface-sublabel',
      cancelled: 'bg-surface-warm-white dark:bg-surface-sublabel',
    },
  },
});

const iconColorVariants = cva('w-5 h-5', {
  variants: {
    status: {
      submitting: 'text-brand-orange animate-corda-spin',
      confirming: 'text-brand-orange animate-corda-spin',
      confirmed: 'text-semantic-success dark:text-status-success',
      failed: 'text-brand-orange',
      expired: 'text-brand-orange',
      cancelled: 'text-text-gray dark:text-text-secondary',
    },
  },
});

const iconForStatus: Record<ToastStatus, LucideIcon> = {
  submitting: Loader2,
  confirming: Loader2,
  confirmed: CheckCircle,
  failed: AlertTriangle,
  expired: AlertTriangle,
  cancelled: Info,
};

const titleForStatus: Record<ToastStatus, string> = {
  submitting: 'Deposit in progress',
  confirming: 'Deposit in progress',
  confirmed: 'Deposit confirmed',
  // Title case to match the heading of the modal these toasts reopen.
  failed: 'Transaction Failed',
  expired: APPROVAL_TIMED_OUT_TITLE,
  cancelled: 'Transaction Cancelled',
};

const retryPromptForStatus: Partial<Record<ToastStatus, string>> = {
  failed: "The deposit didn't go through.",
  expired: approvalTimedOutMessage('deposit'),
  cancelled: USER_CANCELLED_MESSAGE,
};

export interface DepositToastProps {
  status: ToastStatus;
  onOpen?: () => void;
  onDismiss?: () => void;
  onRetry?: () => void;
  txHash?: string;
  className?: string;
}

export function DepositToast({ status, onOpen, onDismiss, onRetry, txHash, className }: DepositToastProps) {
  const Icon = iconForStatus[status];
  const isInProgress = status === 'submitting' || status === 'confirming';
  const explorerUrl = solanaExplorerTransactionUrl(txHash);

  return (
    <button
      type='button'
      onClick={onOpen}
      className={cn(
        'bg-white dark:bg-surface-primary-panel rounded-xl shadow-[0px_4px_24px_rgba(0,0,0,0.10)] px-5 py-4 flex items-center gap-4 w-[400px] animate-corda-toast-in',
        'cursor-pointer hover:shadow-[0px_6px_28px_rgba(0,0,0,0.14)] transition-shadow text-left',
        className
      )}
    >
      <span className={iconWrapVariants({ status })}>
        <Icon className={iconColorVariants({ status })} />
      </span>

      <div className='flex-1 min-w-0'>
        <p className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{titleForStatus[status]}</p>
        {status === 'submitting' && <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>{WALLET_APPROVAL_PROMPT}</p>}
        {status === 'confirming' && <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>Confirm on blockchain...</p>}
        {status === 'confirmed' && explorerUrl && (
          <a
            href={explorerUrl}
            target='_blank'
            rel='noopener noreferrer'
            onClick={(e) => e.stopPropagation()}
            className='flex items-center gap-1 font-display text-label-sm text-brand-orange hover:text-brand-orange-hover transition-colors'
          >
            View on Solana Explorer
            <ExternalLink className='w-3 h-3' />
          </a>
        )}
        {retryPromptForStatus[status] && (
          <p className='font-display text-label-sm text-text-gray dark:text-text-secondary'>
            {retryPromptForStatus[status]}{' '}
            <span
              role='button'
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onRetry?.();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.stopPropagation();
                  onRetry?.();
                }
              }}
              className='text-brand-orange hover:text-brand-orange-hover font-medium transition-colors cursor-pointer'
            >
              Try again.
            </span>
          </p>
        )}
      </div>

      {isInProgress ? (
        <span className='text-text-light-gray dark:text-text-tertiary shrink-0'>
          <ArrowRight className='w-5 h-5' />
        </span>
      ) : (
        <span
          role='button'
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            onDismiss?.();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.stopPropagation();
              onDismiss?.();
            }
          }}
          className='text-text-light-gray dark:text-text-tertiary hover:text-text-dark-gray dark:hover:text-text-secondary transition-colors shrink-0 cursor-pointer'
          aria-label='Dismiss'
        >
          <X className='w-5 h-5' />
        </span>
      )}
    </button>
  );
}
