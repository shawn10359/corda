import { cn } from '@/lib/utils';

export interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  label?: string;
}

const sizeClasses = {
  sm: 'w-3.5 h-3.5 border-[1.5px]',
  md: 'w-[18px] h-[18px] border-2',
  lg: 'w-7 h-7 border-2',
};

export function Spinner({ size = 'md', className, label = 'Loading' }: SpinnerProps) {
  return (
    <span
      className={cn('inline-block rounded-full border-brand-orange/20 border-t-brand-orange animate-corda-spin', sizeClasses[size], className)}
      role='status'
      aria-label={label}
    />
  );
}
