import { cn } from '@/lib/utils';

export interface RedeemTriggerCardProps {
  label?: string;
  amount: string;
  onRedeem: () => void;
  /** When false, the Redeem button is disabled / greyed out. */
  redeemable?: boolean;
  /** Tooltip / aria-label explaining why redeem is disabled. */
  disabledReason?: string;
  className?: string;
}

export function RedeemTriggerCard({ label = 'Your deposit', amount, onRedeem, redeemable = true, disabledReason, className }: RedeemTriggerCardProps) {
  return (
    <div
      className={cn(
        'bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base rounded-xl shadow-card',
        'px-7 py-5 flex items-center justify-between gap-4',
        className
      )}
    >
      <div>
        <p className='font-display font-medium text-label-md text-text-gray dark:text-text-secondary'>{label}</p>
        <p className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mt-0.5'>{amount}</p>
      </div>
      <button
        type='button'
        onClick={() => redeemable && onRedeem()}
        disabled={!redeemable}
        title={!redeemable ? disabledReason : undefined}
        aria-label={!redeemable && disabledReason ? `Redeem (${disabledReason})` : 'Redeem'}
        className={cn(
          'h-[40px] px-5 rounded-lg border font-display font-medium text-label-md transition-colors',
          redeemable
            ? 'border-border-med dark:border-lines-base text-text-charcoal dark:text-text-primary bg-white dark:bg-surface-primary-panel hover:bg-surface-warm-white dark:hover:bg-surface-sublabel cursor-pointer'
            : 'border-border-subtle dark:border-lines-base text-text-light-gray dark:text-text-tertiary bg-surface-warm-white dark:bg-surface-sublabel cursor-not-allowed'
        )}
      >
        Redeem
      </button>
    </div>
  );
}
