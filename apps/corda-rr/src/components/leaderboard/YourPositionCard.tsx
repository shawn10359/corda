import { Info } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface YourPositionCardProps {
  /** Pre-formatted points number, e.g. "220,150". */
  points: string;
  /** Wallet address shown below the inner gradient card. */
  address: string;
  /** "Updated 2min ago" timestamp. */
  updatedAt?: string;
  /** Status dot tone for the wallet row (e.g. "will retain" = success). */
  walletStatusTone?: 'success' | 'warning' | 'neutral';
  profileHref?: string;
  className?: string;
}

export function YourPositionCard({
  points,
  address,
  updatedAt = 'Updated 2min ago',
  walletStatusTone = 'success',
  profileHref = '/portfolio',
  className,
}: YourPositionCardProps) {
  return (
    <article
      className={cn(
        'rounded-xl bg-white dark:bg-surface-primary-panel',
        'border border-border-subtle dark:border-lines-base',
        'p-4 flex flex-col gap-3',
        className
      )}
    >
      <header className='flex items-baseline justify-between gap-2'>
        <h3 className='font-display font-medium text-label-md text-text-black dark:text-text-primary'>Your Position</h3>
        {updatedAt ? <span className='font-display text-body-sm text-text-tertiary'>{updatedAt}</span> : null}
      </header>

      <div className='rounded-md bg-hero-gradient p-4 flex items-center justify-between gap-3 text-white'>
        <div className='flex items-center gap-2 min-w-0'>
          <span className='w-7 h-7 rounded-md bg-white/15 backdrop-blur-sm inline-flex items-center justify-center shrink-0'>
            <img src='/icons/corda-logo.svg' alt='' className='w-4 h-4 invert' />
          </span>
          <span className='font-display font-medium text-heading-sm text-white'>{points}</span>
          <span className='font-display text-body-sm text-white/85'>Points</span>
        </div>
        <Info className='w-4 h-4 text-white/85 shrink-0' />
      </div>

      <div className='flex items-center gap-2'>
        <span
          className={cn(
            'w-2 h-2 rounded-full shrink-0',
            walletStatusTone === 'success' && 'bg-status-success',
            walletStatusTone === 'warning' && 'bg-status-warning',
            walletStatusTone === 'neutral' && 'bg-text-tertiary'
          )}
        />
        <span className='font-mono text-body-sm text-text-secondary truncate'>{address}</span>
      </div>

      <a href={profileHref} className='font-display text-label-sm text-text-secondary hover:text-text-primary underline'>
        View your Profile →
      </a>
    </article>
  );
}
