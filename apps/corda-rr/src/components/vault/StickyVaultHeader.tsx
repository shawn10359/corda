import { useEffect, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';
import { cn } from '@/lib/utils';

export interface StickyVaultHeaderProps {
  vaultName: string;
  vaultLabel?: string;
  /** Pre-formatted stats shown inline. */
  stats: { label: string; value: string; unit?: string }[];
  /** Qualifier shown on its own line under the stats. */
  footnote?: string;
  /** Pre-formatted "Your Position" copy. */
  positionValue: string;
  positionTokensLabel?: string;
  backHref?: string;
  /** Show the sticky header after the user has scrolled past this many pixels. */
  threshold?: number;
  className?: string;
}

export function StickyVaultHeader({
  vaultName,
  vaultLabel = 'EPIC',
  stats,
  footnote,
  positionValue,
  positionTokensLabel,
  backHref = '/explore',
  threshold = 220,
  className,
}: StickyVaultHeaderProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > threshold);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [threshold]);

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        'fixed top-0 left-0 right-0 z-30',
        // Always-dark chrome — `--graphic-black` is static across themes.
        'bg-graphic-black border-b border-white/10',
        'transition-transform duration-200 ease-out',
        visible ? 'translate-y-0' : '-translate-y-full pointer-events-none',
        className
      )}
    >
      <div className='max-w-content mx-auto px-8 min-h-12 py-1 flex items-center gap-4'>
        <Link to={backHref} aria-label='Back to vaults' className='text-white/70 hover:text-white'>
          <ChevronLeft className='w-4 h-4' />
        </Link>

        <div className='flex items-center gap-2 min-w-0'>
          <span className='w-6 h-6 rounded-md bg-hero-gradient inline-flex items-center justify-center shrink-0'>
            <span className='font-display font-medium text-label-sm text-white'>{vaultName.charAt(0)}</span>
          </span>
          <span className='font-display font-medium text-label-md text-white truncate'>{vaultName}</span>
          <span className='inline-flex items-center gap-1 h-6 px-2 rounded-md border border-white/15 font-display text-label-sm text-white/70'>
            {vaultLabel}
          </span>
        </div>

        <div className='hidden md:flex flex-col items-center flex-1'>
          <div className='flex items-center gap-5 justify-center'>
            {stats.map((s) => (
              <div key={s.label} className='flex items-center gap-1.5'>
                <span className='font-display text-body-sm text-white/50'>{s.label}</span>
                <span className='font-display font-medium text-label-sm text-white'>{s.value}</span>
                {s.unit ? <span className='font-display text-body-sm text-white/50'>{s.unit}</span> : null}
              </div>
            ))}
          </div>
          {footnote ? <p className='font-display text-label-sm text-white/50 leading-4'>{footnote}</p> : null}
        </div>

        <div className='flex items-center gap-2 shrink-0'>
          <span className='font-display text-body-sm text-white/50'>Your Position</span>
          <span className='font-display font-medium text-label-sm text-white'>{positionValue}</span>
          {positionTokensLabel ? (
            <span className='inline-flex items-center h-6 px-2 rounded-round bg-white/10 font-display text-label-sm text-white/70'>{positionTokensLabel}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
