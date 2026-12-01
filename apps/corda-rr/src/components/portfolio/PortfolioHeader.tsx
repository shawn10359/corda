import { cn } from '@/lib/utils';

export interface PortfolioHeaderProps {
  /** When true, shows the Redeem + Deposit CTAs in the header. */
  showActions?: boolean;
  onDeposit?: () => void;
  onRedeem?: () => void;
  className?: string;
}

export function PortfolioHeader({ showActions = false, onDeposit, onRedeem, className }: PortfolioHeaderProps) {
  return (
    <header className={cn('w-full border-b border-lines-base bg-surface-base', className)}>
      <div className='max-w-content mx-auto px-8 pt-6 pb-6 flex items-end justify-between gap-6 flex-wrap'>
        <div className='flex flex-col gap-1'>
          <h1 className='font-display font-medium text-heading-lg text-text-primary'>Portfolio Overview</h1>
        </div>
        {/* {showActions ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRedeem}
              className="h-9 px-5 rounded-md border border-lines-base bg-transparent text-text-primary font-display font-medium text-label-md hover:bg-surface-sublabel transition-colors"
            >
              Redeem
            </button>
            <button
              type="button"
              onClick={onDeposit}
              className="h-9 px-5 rounded-md bg-brand-orange text-white font-display font-medium text-label-md hover:bg-brand-orange-hover transition-colors"
            >
              Deposit
            </button>
          </div>
        ) : null} */}
      </div>
    </header>
  );
}
