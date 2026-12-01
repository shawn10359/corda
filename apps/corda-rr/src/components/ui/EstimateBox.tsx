import { cn } from '@/lib/utils';

export interface EstimateBoxRow {
  label: string;
  value: string;
  /** When true, the value renders in muted gray (for secondary lines like
   *  "Estimated value ≈ $X"). Defaults to false (emphasised). */
  muted?: boolean;
}

export interface EstimateBoxProps {
  rows: EstimateBoxRow[];
  className?: string;
}

/**
 * Compact "you'll receive (est.)" preview shown below a deposit/redemption
 * input. White-warm card with key/value rows.
 */
export function EstimateBox({ rows, className }: EstimateBoxProps) {
  return (
    <div className={cn('bg-surface-warm-white dark:bg-surface-sublabel rounded-xl px-5 py-4 space-y-2', className)}>
      {rows.map((row) => (
        <div key={row.label} className='flex items-center justify-between'>
          <span className='font-display text-label-md text-text-gray dark:text-text-secondary'>{row.label}</span>
          <span
            className={cn(
              'font-display text-label-md',
              row.muted ? 'text-text-gray dark:text-text-secondary' : 'font-medium text-text-black dark:text-text-primary'
            )}
          >
            {row.value}
          </span>
        </div>
      ))}
    </div>
  );
}
