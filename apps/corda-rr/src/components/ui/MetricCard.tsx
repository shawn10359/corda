import { cn } from '@/lib/utils';
import InfoIcon from '@/components/ui/InfoIcon';
import { InfoPopover } from '@/components/ui/InfoPopover';

export interface MetricCardProps {
  label: string;
  value: string;
  /** Small text rendered immediately after the value (e.g. "USDC", "%"). */
  unit?: string;
  /** Optional pill rendered in the value row (right side) — e.g. "+1.2% (30D)". */
  delta?: string;
  deltaTone?: 'neutral' | 'positive' | 'negative';
  className?: string;
  /** Legacy slot rendered to the right of the value. Prefer `delta` for change pills. */
  children?: React.ReactNode;
  /** Top-right slot (range toggle, etc.). */
  headerRight?: React.ReactNode;
  /** Right-side slot for charts/sparklines (hero variant only). */
  chart?: React.ReactNode;
  /** A second labeled stat, rendered level with the primary one (hero
   *  variant only) — its label sits in the top row beside `label`, and
   *  its value sits in the value row beside `value`, same size and
   *  baseline. E.g. "Target yield" / "Performance" side by side. Put a range
   *  toggle in `headerRight`, not in this label — it stays top-right
   *  regardless of which stat it's toggling. Takes priority over `delta`
   *  when both are given. */
  secondaryStat?: { label: React.ReactNode; value: string; infoText?: string };
  /** Small print, bottom right (hero variant only). */
  footnote?: string;
  showInfo?: boolean;
  infoText?: string;
  icon?: React.ReactNode;
  iconColor?: string;
  /** "compact" (default) = standard dark card. "hero" = gradient banner with large value + chart slot. */
  variant?: 'compact' | 'hero';
}

const DELTA_TONE_CLASSES: Record<NonNullable<MetricCardProps['deltaTone']>, string> = {
  neutral: 'bg-text-black/[0.06] text-text-gray dark:bg-surface-sublabel dark:text-text-secondary',
  positive: 'bg-semantic-success/10 text-semantic-success dark:bg-status-success/15 dark:text-status-success',
  negative: 'bg-semantic-error/10 text-semantic-error dark:bg-semantic-error/15 dark:text-semantic-error',
};

export function MetricCard(props: MetricCardProps) {
  if (props.variant === 'hero') {
    return <HeroMetricCard {...props} />;
  }
  return <CompactMetricCard {...props} />;
}

function CompactMetricCard({
  label,
  value,
  unit,
  delta,
  deltaTone = 'neutral',
  className,
  children,
  headerRight,
  showInfo = false,
  infoText,
  icon,
  iconColor = 'bg-brand-orange/10 text-brand-orange',
}: MetricCardProps) {
  return (
    <div
      className={cn(
        'rounded-md p-5 flex flex-col justify-between min-h-[110px] gap-4',
        'bg-white border border-border-med',
        'dark:bg-surface-base dark:border-lines-base',
        className
      )}
    >
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-2 min-w-0'>
          {icon && <span className={cn('w-5 h-5 rounded-sm flex items-center justify-center shrink-0', iconColor)}>{icon}</span>}
          <span className='font-display text-label-md text-text-light-gray dark:text-text-tertiary truncate'>{label}</span>
        </div>
        <div className='flex items-center gap-2 shrink-0'>
          {headerRight}
          {showInfo && <InfoIcon infoText={infoText} tone='dark' />}
        </div>
      </div>

      <div className='flex items-end justify-between gap-3'>
        <span className={cn('font-display text-stat-sm', 'text-text-black dark:text-text-primary')}>
          {value}
          {unit && <span className='ml-1.5 font-display text-label-md text-text-light-gray dark:text-text-tertiary'>{unit}</span>}
        </span>
        <div className='flex items-center gap-2'>
          {delta && <span className={cn('inline-flex font-display text-label-sm px-2 py-1 rounded-md', DELTA_TONE_CLASSES[deltaTone])}>{delta}</span>}
          {children}
        </div>
      </div>
    </div>
  );
}

function HeroMetricCard({ label, value, unit, delta, className, headerRight, chart, secondaryStat, footnote, showInfo = false, infoText }: MetricCardProps) {
  // A single grid (rather than two independent flex rows) so the
  // secondary stat's label and value share one column — and therefore
  // one width — and line up vertically no matter how their text widths
  // compare to the primary label/value's. Two independent flex rows
  // can't guarantee that: each row's items shift based on that row's own
  // sibling widths, which differ between a short label ("Yield") and a
  // wide value ("10.00%").
  const hasSecondary = Boolean(secondaryStat);
  const lastCol = hasSecondary ? 'col-start-3' : 'col-start-2';
  // secondaryStat.value carries its own trailing "%" (e.g. formatPercent
  // output) rather than a separate `unit` prop — split it off here so it
  // renders at the same dimmed, smaller size as the primary stat's unit
  // instead of inheriting the full stat-lg size of the number.
  const secondaryHasPercent = secondaryStat?.value.endsWith('%') ?? false;
  const secondaryValueText = secondaryHasPercent ? secondaryStat!.value.slice(0, -1) : secondaryStat?.value;
  return (
    <div className={cn('rounded-xl bg-hero-gradient relative px-6 py-4', className)}>
      <div className={cn('grid gap-x-6 gap-y-4 relative z-10', hasSecondary ? 'grid-cols-[auto_auto_1fr]' : 'grid-cols-[auto_1fr]')}>
        <span className='col-start-1 row-start-1 self-start inline-flex items-center gap-2 font-display text-label-lg text-white'>
          {label}
          {showInfo && infoText && <InfoPopover infoText={infoText} ariaLabel={`About ${typeof label === 'string' ? label : 'this metric'}`} />}
        </span>
        {secondaryStat && (
          <span className='col-start-2 row-start-1 self-start inline-flex items-center gap-2 font-display text-label-lg text-white/70 pl-6 border-l border-white/20'>
            {secondaryStat.label}
            {secondaryStat.infoText && (
              <InfoPopover
                infoText={secondaryStat.infoText}
                ariaLabel={`About ${typeof secondaryStat.label === 'string' ? secondaryStat.label : 'this metric'}`}
              />
            )}
          </span>
        )}
        <div className={cn(lastCol, 'row-start-1 flex items-center justify-end gap-3')}>{headerRight}</div>

        <div className='col-start-1 row-start-2 flex flex-col items-start gap-3 self-end'>
          <span className='font-display text-stat-lg text-white leading-none'>
            {value}
            {unit && <span className='ml-2 font-display text-label-lg text-white/80'>{unit}</span>}
          </span>
          {!secondaryStat && delta && <span className='inline-flex font-display text-label-sm px-2.5 py-1 rounded-md bg-black/30 text-white'>{delta}</span>}
        </div>
        {secondaryStat && (
          <span className='col-start-2 row-start-2 self-end font-display text-stat-lg text-white leading-none pl-6 border-l border-white/20'>
            {secondaryValueText}
            {secondaryHasPercent && <span className='font-display text-label-lg text-white/80'>%</span>}
          </span>
        )}
        {chart && <div className={cn(lastCol, 'row-start-2 self-end w-full h-[80px] overflow-hidden rounded-b-xl')}>{chart}</div>}
        {footnote && (
          <p
            className={cn(
              'col-span-full row-start-3 font-display text-label-lg leading-snug text-white/90',
              'md:col-span-1 md:row-start-2 md:self-end md:justify-self-end md:max-w-[280px] md:text-right',
              hasSecondary ? 'md:col-start-3' : 'md:col-start-2'
            )}
          >
            {footnote}
          </p>
        )}
      </div>
    </div>
  );
}
