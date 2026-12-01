import { cn } from '@/lib/utils';

export interface HeroStatTileProps {
  label: string;
  value: string;
  /** Suffix shown next to the value (e.g. "USDC", "pts"). */
  unit?: string;
  /** Optional sub-line beneath the value (status text, etc.). */
  subtitle?: React.ReactNode;
  /** Optional slot at the bottom (e.g. "View your Profile →" link). */
  footer?: React.ReactNode;
  /** Optional slot to the right of the value (e.g. Sparkline). */
  chart?: React.ReactNode;
  /** Stack vertically (default) or split horizontally. */
  layout?: 'stack' | 'split';
  className?: string;
}

export function HeroStatTile({ label, value, unit, subtitle, footer, chart, layout = 'split', className }: HeroStatTileProps) {
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl bg-hero-gradient text-text-inverted dark:text-text-white-static',
        'p-5 min-h-[120px] flex',
        layout === 'split' ? 'items-stretch' : 'flex-col justify-between',
        className
      )}
    >
      <div className={cn('flex flex-col gap-1', layout === 'split' ? 'min-w-0 flex-1' : '')}>
        <span className='font-display text-body-sm text-white/85'>{label}</span>
        <div className='flex items-baseline gap-1.5'>
          <span className='font-display font-medium text-heading-lg text-white'>{value}</span>
          {unit ? <span className='font-display text-body-md text-white/85'>{unit}</span> : null}
        </div>
        {subtitle ? <div className='mt-1 font-display text-body-sm text-white/85'>{subtitle}</div> : null}
        {footer ? <div className='mt-auto pt-3'>{footer}</div> : null}
      </div>

      {chart ? <div className='w-[45%] h-auto pl-4 flex items-end'>{chart}</div> : null}
    </div>
  );
}
