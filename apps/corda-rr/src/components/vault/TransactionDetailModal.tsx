import { useEffect, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Check, Copy, ExternalLink, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import InfoIcon from '@/components/ui/InfoIcon';
import { StepperStripe, type StepState } from '@/components/ui/StepperStripe';
import { NotificationPrefs } from '@/components/vault/transaction-flow/NotificationPrefs';

export type TxStatus = 'pending' | 'confirming' | 'completed' | 'failed';

export interface TxFieldRow {
  label: string;
  value: React.ReactNode;
  info?: string;
  /** Render an inline copy-to-clipboard button next to the value. */
  copyable?: string;
  /** Right-aligned external link icon (Solana Explorer, etc.). */
  externalLink?: string;
  /** Visually deemphasize the row (used for the timestamp callout pill). */
  emphasis?: 'muted';
  /** Render as a status pill instead of plain text. */
  statusPill?: { label: string; tone: 'pending' | 'success' | 'failed' };
}

export interface TransactionDetailModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant: 'deposit' | 'redemption';
  /** Overall transaction status — drives the stepper. */
  status: TxStatus;
  /** Top callout row, e.g. "Estimated completion: 15 minutes". */
  callout?: { label: string; value: string };
  /** Amount / fees rows. */
  amountRows: TxFieldRow[];
  /** Status, addresses, hashes. */
  detailRows: TxFieldRow[];
  /** Initial notification toggle state. */
  notifications?: boolean;
}

const TITLES: Record<TransactionDetailModalProps['variant'], string> = {
  deposit: 'Review your Deposit',
  redemption: 'Redeem details',
};

export function TransactionDetailModal({
  open,
  onOpenChange,
  variant,
  status,
  callout,
  amountRows,
  detailRows,
  notifications: notificationsProp = false,
}: TransactionDetailModalProps) {
  const [notifications, setNotifications] = useState(notificationsProp);

  useEffect(() => setNotifications(notificationsProp), [notificationsProp, open]);
  const [summaryCopied, copySummary] = useCopyFeedback();

  const steps = buildSteps(status);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className='fixed inset-0 bg-black/40 backdrop-blur-sm z-50 animate-corda-overlay-fade' />
        <div className='fixed inset-0 z-50 flex items-start justify-center p-4 pt-[8vh] pointer-events-none overflow-y-auto'>
          <DialogPrimitive.Content
            className={cn(
              'bg-white dark:bg-surface-primary-panel',
              'border border-border-subtle dark:border-lines-base',
              'rounded-xl shadow-modal',
              'w-[640px] max-w-full pointer-events-auto',
              'animate-corda-overlay-fade focus:outline-none'
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div className='px-8 pt-7 pb-4 flex items-center justify-between'>
              <DialogPrimitive.Title className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>
                {TITLES[variant]}
              </DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <button
                  type='button'
                  className='w-8 h-8 rounded-full bg-surface-warm-white dark:bg-surface-sublabel text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary flex items-center justify-center transition-colors'
                  aria-label='Close'
                >
                  <X className='w-4 h-4' />
                </button>
              </DialogPrimitive.Close>
            </div>

            <div className='px-8 pb-7 flex flex-col gap-6'>
              <StepperStripe steps={steps} />

              {callout ? (
                <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-md px-5 py-3 flex items-center justify-between'>
                  <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{callout.label}</span>
                  <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{callout.value}</span>
                </div>
              ) : null}

              <FieldGroup rows={amountRows} />

              <div className='h-px bg-border-subtle dark:bg-lines-base' />

              <FieldGroup rows={detailRows} />

              <NotificationPrefs notifications={notifications} onToggle={() => setNotifications((v) => !v)} />

              <div className='flex flex-col gap-2 pt-2'>
                <button
                  type='button'
                  onClick={() => {
                    const summary = [...amountRows, ...detailRows]
                      .filter((r) => r.label)
                      .map((r) => {
                        const value = r.statusPill?.label ?? r.copyable ?? (typeof r.value === 'string' ? r.value : '');
                        return `${r.label}: ${value}`;
                      })
                      .join('\n');
                    copySummary(summary);
                  }}
                  className='h-11 w-full rounded-md border border-lines-base font-display font-medium text-label-md text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
                >
                  {summaryCopied ? (
                    <span className='inline-flex items-center gap-1.5'>
                      <Check className='w-4 h-4' />
                      Copied
                    </span>
                  ) : (
                    'Copy Transaction Details'
                  )}
                </button>
                <button
                  type='button'
                  onClick={() => onOpenChange(false)}
                  className='h-11 w-full rounded-md bg-text-black text-white font-display font-medium text-label-md hover:bg-text-charcoal transition-colors'
                >
                  Close
                </button>
              </div>
            </div>
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function FieldGroup({ rows }: { rows: TxFieldRow[] }) {
  return (
    <div className='flex flex-col gap-3'>
      {rows.map((row, i) => (
        <FieldRow key={i} row={row} />
      ))}
    </div>
  );
}

function FieldRow({ row }: { row: TxFieldRow }) {
  if (row.emphasis === 'muted') {
    return (
      <div className='bg-surface-warm-white dark:bg-surface-sublabel rounded-md px-5 py-3 text-center font-display text-label-md text-text-gray dark:text-text-secondary'>
        {row.value}
      </div>
    );
  }

  return (
    <div className='flex items-center justify-between gap-4'>
      <span className='flex items-center gap-1 font-display text-body-md text-text-gray dark:text-text-secondary'>
        {row.label}
        {row.info ? <InfoIcon infoText={row.info} align='left' /> : null}
      </span>
      <div className='flex items-center gap-2'>
        {row.statusPill ? (
          <StatusPill {...row.statusPill} />
        ) : (
          <span className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>{row.value}</span>
        )}
        {row.copyable ? <CopyButton value={row.copyable} /> : null}
        {row.externalLink ? (
          <a
            href={row.externalLink}
            target='_blank'
            rel='noreferrer'
            className='inline-flex items-center gap-1 font-display font-medium text-label-md text-text-black dark:text-text-primary hover:text-brand-orange'
          >
            View on Solana Explorer
            <ExternalLink className='w-3.5 h-3.5' />
          </a>
        ) : null}
      </div>
    </div>
  );
}

/** Copy text to the clipboard and report `copied` for a short time after success. */
function useCopyFeedback(durationMs = 2000) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), durationMs);
    return () => clearTimeout(timer);
  }, [copied, durationMs]);

  const copy = (text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  };

  return [copied, copy] as const;
}

function CopyButton({ value }: { value: string }) {
  const [copied, copy] = useCopyFeedback();
  return (
    <button
      type='button'
      aria-label={copied ? 'Copied' : 'Copy'}
      onClick={() => copy(value)}
      className='text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary transition-colors'
    >
      {copied ? <Check className='w-3.5 h-3.5' /> : <Copy className='w-3.5 h-3.5' />}
    </button>
  );
}

function StatusPill({ label, tone }: { label: string; tone: 'pending' | 'success' | 'failed' }) {
  const toneClasses: Record<typeof tone, string> = {
    pending: 'bg-semantic-warning/10 text-semantic-warning dark:bg-surface-sublabel dark:text-status-warning',
    success: 'bg-semantic-success/10 text-semantic-success dark:bg-surface-sublabel dark:text-status-success',
    failed: 'bg-semantic-error/10 text-semantic-error dark:bg-surface-sublabel dark:text-semantic-error',
  };
  const dotTone: Record<typeof tone, string> = {
    pending: 'bg-status-warning',
    success: 'bg-status-success',
    failed: 'bg-semantic-error',
  };
  return (
    <span className={cn('inline-flex items-center gap-1.5 h-6 px-2.5 rounded-round font-display text-label-sm', toneClasses[tone])}>
      <span className={cn('w-1.5 h-1.5 rounded-full', dotTone[tone])} />
      {label}
    </span>
  );
}

function buildSteps(status: TxStatus) {
  // A settled transaction only moves through two states the investor can act
  // on: Submitted and Completed. The old middle "Confirming" step implied a
  // network-confirmation wait, but a pending deposit/redemption is actually
  // waiting for the curator to settle it — so we omit that step rather than
  // show a progress bar that misrepresents what is happening.
  const submitted: StepState = status === 'pending' ? 'active' : 'done';
  const completed: StepState = status === 'completed' ? 'done' : 'pending';

  return [
    { label: 'Submitted', state: submitted },
    { label: 'Completed', state: completed },
  ];
}
