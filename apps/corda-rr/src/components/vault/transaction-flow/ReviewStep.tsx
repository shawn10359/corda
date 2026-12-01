import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { StatusBanner, type StatusBannerProps } from '@/components/ui/StatusBanner';
import { SummaryRow, type SummaryRowProps } from '@/components/vault/transaction-flow/SummaryRow';
import { AmountHeaderCard } from '@/components/vault/transaction-flow/AmountHeaderCard';

export interface ReviewAcceptance {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function ReviewCheckbox({
  checked,
  onChange,
  disabled = false,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={`flex items-start gap-3 ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}>
      <input
        type='checkbox'
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className='mt-0.5 w-4 h-4 shrink-0 rounded border-border-med dark:border-lines-base text-brand-orange accent-brand-orange focus:ring-brand-orange'
      />
      <span className='font-display text-label-sm text-text-gray dark:text-text-secondary leading-[165%]'>{children}</span>
    </label>
  );
}

export interface ReviewStepProps {
  title: string;
  amountLabel: string;
  amount: string;
  tokenIcon?: ReactNode;
  /** Unit shown inline after amount (e.g. "USDC"). */
  unit?: string;
  receiveText?: string;
  /** Vault name pill in the amount card bottom row. */
  vaultName?: string;
  /** Balance text on the right of the vault pill. */
  balanceText?: string;
  /** When true, the amount header sits inside a tinted card. */
  amountAsCard?: boolean;
  summaryRows: SummaryRowProps[];
  totalLabel: string;
  totalValue: string;
  /** One checkbox each, in order; Confirm stays disabled until every one is ticked. */
  acceptances: ReviewAcceptance[];
  warningBanner?: Pick<StatusBannerProps, 'variant' | 'title' | 'subtitle'>;
  /** Informational banner (e.g. NAV cut-off / rollover) shown above the total. */
  infoBanner?: Pick<StatusBannerProps, 'variant' | 'title' | 'subtitle'>;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  /** Rendered between the acceptances and the spacer. */
  signature?: ReactNode;
  /** Extra Confirm gate beside `acceptances`. */
  confirmDisabled?: boolean;
}

export function ReviewStep({
  title,
  amountLabel,
  amount,
  tokenIcon,
  unit,
  receiveText,
  vaultName,
  balanceText,
  amountAsCard = false,
  summaryRows,
  totalLabel,
  totalValue,
  acceptances,
  confirmDisabled = false,
  warningBanner,
  infoBanner,
  confirmLabel,
  onCancel,
  onConfirm,
  signature,
}: ReviewStepProps) {
  return (
    /* Full-height flex column: scrollable body + sticky footer */
    <div className='h-full flex flex-col'>
      {/* ── Scrollable body ── */}
      <div className='flex-1 overflow-y-auto'>
        {/*
          min-h-full + flex-col lets the flex-1 spacer push the warning
          banner to the bottom even when content is short.
        */}
        <div className='flex flex-col gap-5 px-7 pt-7 pb-6 min-h-full'>
          {/* Header */}
          <DialogPrimitive.Title className='font-display font-semibold text-heading-sm text-text-black dark:text-text-primary'>{title}</DialogPrimitive.Title>

          {/* Amount card */}
          <AmountHeaderCard
            label={amountLabel}
            amount={amount}
            tokenIcon={tokenIcon}
            unit={unit}
            receiveText={receiveText}
            vaultName={vaultName}
            balanceText={balanceText}
            flat={!amountAsCard}
          />

          {!amountAsCard && <hr className='border-border-subtle dark:border-lines-base' />}

          {/* Summary rows */}
          <div className='space-y-0'>
            {summaryRows.map((row) => (
              <SummaryRow key={row.label} {...row} />
            ))}
          </div>

          {/* Info banner — NAV cut-off / rollover messaging */}
          {infoBanner && <StatusBanner variant={infoBanner.variant ?? 'info'} title={infoBanner.title} subtitle={infoBanner.subtitle} />}

          {/* Total banner — solid orange per Figma */}
          <div className='bg-brand-orange rounded-lg px-4 py-3 flex items-center justify-between'>
            <span className='font-display font-medium text-label-md text-white'>{totalLabel}</span>
            <span className='font-display font-medium text-label-md text-white'>{totalValue}</span>
          </div>

          {/* Acceptances */}
          {acceptances.length > 0 && (
            <div className='flex flex-col gap-3'>
              {acceptances.map((acceptance, index) => (
                <ReviewCheckbox key={index} checked={acceptance.checked} onChange={acceptance.onChange}>
                  {acceptance.label}
                </ReviewCheckbox>
              ))}
            </div>
          )}

          {signature}

          {/* Spacer — pushes warning banner to bottom */}
          <div className='flex-1' />

          {/* Warning banner — pinned just above the sticky footer */}
          {warningBanner && <StatusBanner variant={warningBanner.variant} title={warningBanner.title} subtitle={warningBanner.subtitle} />}
        </div>
      </div>

      {/* ── Sticky footer ── */}
      <div className='shrink-0 flex items-center gap-4 px-7 py-5 bg-white dark:bg-surface-primary-panel'>
        <button
          type='button'
          onClick={onCancel}
          className='font-display font-medium text-label-md text-text-gray dark:text-text-secondary underline hover:text-text-black dark:hover:text-text-primary transition-colors whitespace-nowrap'
        >
          Cancel
        </button>
        <button
          type='button'
          onClick={onConfirm}
          disabled={!acceptances.every((acceptance) => acceptance.checked) || confirmDisabled}
          className='flex-1 h-12 rounded-lg font-display font-medium text-label-md bg-white border border-border-med text-text-black hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors dark:bg-white dark:text-text-black dark:hover:bg-gray-100'
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
