import { cn } from '@/lib/utils';

export interface StripeBarProps {
  /** 0-1 fill ratio. Values outside the range are clamped. */
  progress: number;
  /** Bar height in px. Default 8. */
  height?: number;
  className?: string;
}

export function StripeBar({ progress, height = 8, className }: StripeBarProps) {
  const pct = Math.max(0, Math.min(1, progress)) * 100;
  return (
    <div
      className={cn('relative w-full rounded-full overflow-hidden', 'bg-stripe-light-gray', className)}
      style={{ height }}
      role='progressbar'
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <div className='absolute inset-y-0 left-0 rounded-full bg-brand-orange transition-[width] duration-500 ease-out' style={{ width: `${pct}%` }} />
    </div>
  );
}
