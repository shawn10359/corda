import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useState, type ReactNode } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, ExternalLink, Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SummaryRow, type SummaryRowProps } from '@/components/vault/transaction-flow/SummaryRow';
import { NotificationPrefs } from '@/components/vault/transaction-flow/NotificationPrefs';
import { StatusBanner, type StatusBannerProps } from '@/components/ui/StatusBanner';

export interface ConfirmedStepProps {
  /** Dialog title for a11y (announces to screen readers; not rendered as a heading). */
  title: string;
  /** Centered heading shown under the green check (e.g. "Deposit Submitted"). */
  successHeading: string;
  /** Body rendered under the heading. */
  successBody?: ReactNode;
  /** Shortened wallet/tx address shown in the dark pill below the heading. */
  walletPillShort: string;
  /** Full wallet/tx hash used by the explorer link. */
  walletPillFull?: string;
  explorerUrl?: string;
  /** Highlighted summary row at the top of the field group (e.g. amount). */
  primaryRow: { label: string; value: string };
  /** Optional expandable fees breakdown shown directly under primaryRow. */
  feesBreakdown?: {
    summaryLabel: string;
    summaryValue: string;
    rows: SummaryRowProps[];
  };
  /** Detail rows shown after the highlighted primary row. */
  detailRows: SummaryRowProps[];
  showNotificationPrefs?: boolean;
  notifications?: boolean;
  onNotificationsToggle?: () => void;
  /** Optional informational banner above the action buttons. */
  infoBanner?: Pick<StatusBannerProps, 'variant' | 'title' | 'subtitle'>;
  /** Primary CTA — dark/black button (e.g. "Done"). */
  primaryAction: { label: string; onClick: () => void };
  /** Optional secondary CTA — outlined button (e.g. "Go to Portfolio"). */
  secondaryAction?: { label: string; onClick: () => void };
  /** Tertiary link rendered below the buttons (e.g. "Track Deposit"). */
  trackLink?: { label: string; href: string };
}

export function ConfirmedStep({
  title,
  successHeading,
  successBody,
  walletPillShort,
  walletPillFull,
  explorerUrl,
  primaryRow,
  feesBreakdown,
  detailRows,
  showNotificationPrefs = false,
  notifications = true,
  onNotificationsToggle,
  infoBanner,
  primaryAction,
  secondaryAction,
  trackLink,
}: ConfirmedStepProps) {
  const [feesOpen, setFeesOpen] = useState(false);

  return (
    <div className='px-7 pt-7 pb-6 flex flex-col gap-5'>
      <DialogPrimitive.Title className='sr-only'>{title}</DialogPrimitive.Title>

      <div className='flex flex-col items-center gap-2 text-center'>
        <span className='w-12 h-12 rounded-full bg-status-success/15 flex items-center justify-center'>
          <CheckCircle2 className='w-7 h-7 text-status-success' aria-hidden='true' />
        </span>
        <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>{successHeading}</h2>
        {successBody ? <div className='font-display text-body-md text-text-gray dark:text-text-secondary text-balance max-w-[420px]'>{successBody}</div> : null}
      </div>

      {explorerUrl ? (
        <a
          href={explorerUrl}
          target='_blank'
          rel='noopener noreferrer'
          title={walletPillFull ?? walletPillShort}
          className='self-center inline-flex items-center gap-2 h-9 px-3 rounded-md bg-text-black/85 text-white/85 hover:text-white transition-colors max-w-full'
        >
          <span className='w-2.5 h-2.5 rounded-full bg-white/40 shrink-0' />
          <span className='font-mono text-label-sm truncate'>{walletPillShort}</span>
          <ExternalLink className='w-3.5 h-3.5 shrink-0' />
        </a>
      ) : (
        <span
          title={walletPillFull ?? walletPillShort}
          className='self-center inline-flex items-center gap-2 h-9 px-3 rounded-md bg-text-black/85 text-white/85 max-w-full'
        >
          <span className='w-2.5 h-2.5 rounded-full bg-white/40 shrink-0' />
          <span className='font-mono text-label-sm truncate'>{walletPillShort}</span>
        </span>
      )}

      <div className='flex flex-col'>
        <div className='flex items-center justify-between rounded-md bg-surface-warm-white dark:bg-surface-sublabel px-5 py-3.5'>
          <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{primaryRow.label}</span>
          <span className='font-display font-medium text-label-lg text-text-black dark:text-text-primary'>{primaryRow.value}</span>
        </div>

        {feesBreakdown ? (
          <div className='border border-border-subtle dark:border-lines-base border-t-0 rounded-b-md overflow-hidden'>
            <button
              type='button'
              onClick={() => setFeesOpen((o) => !o)}
              aria-expanded={feesOpen}
              className='w-full flex items-center justify-between px-5 py-3 hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
            >
              <span className='font-display text-body-md text-text-gray dark:text-text-secondary'>{feesBreakdown.summaryLabel}</span>
              <span className='inline-flex items-center gap-1.5 font-display font-medium text-label-md text-text-black dark:text-text-primary'>
                {feesBreakdown.summaryValue}
                {feesOpen ? <ChevronUp className='w-3.5 h-3.5' /> : <ChevronDown className='w-3.5 h-3.5' />}
              </span>
            </button>
            {feesOpen ? (
              <div className='px-5 pb-3 pt-1 flex flex-col'>
                {feesBreakdown.rows.map((r) => (
                  <SummaryRow key={r.label} {...r} />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className='flex flex-col pt-3'>
          {detailRows.map((row) => (
            <SummaryRow key={row.label} {...row} />
          ))}
        </div>
      </div>

      {showNotificationPrefs && onNotificationsToggle ? <NotificationPrefs notifications={notifications} onToggle={onNotificationsToggle} /> : null}

      {infoBanner ? <StatusBanner variant={infoBanner.variant} title={infoBanner.title} subtitle={infoBanner.subtitle} /> : null}

      <div className={cn('flex gap-3', !secondaryAction && 'flex-col')}>
        {secondaryAction ? (
          <button
            type='button'
            onClick={secondaryAction.onClick}
            className='flex-1 h-11 rounded-md border border-lines-base font-display font-medium text-label-md text-text-black dark:text-text-primary hover:bg-surface-warm-white dark:hover:bg-surface-sublabel transition-colors'
          >
            {secondaryAction.label}
          </button>
        ) : null}
        <button
          type='button'
          onClick={primaryAction.onClick}
          className={cn('flex-1 h-11 rounded-md font-display font-medium text-label-md transition-colors', 'bg-text-black text-white hover:bg-text-charcoal')}
        >
          {primaryAction.label}
        </button>
      </div>

      {trackLink ? (
        <a href={trackLink.href} className='self-center font-display text-label-md text-text-black dark:text-text-primary underline hover:text-brand-orange'>
          {trackLink.label}
        </a>
      ) : null}
    </div>
  );
}

void Info; /* re-export-friendly to avoid tree-shaking edge cases when callers
              extend with info icons next to summary rows */
