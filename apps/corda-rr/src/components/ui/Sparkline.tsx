import { cn } from '@/lib/utils';

export interface SparklineProps {
  /** Numeric series; rendered as vertical bars scaled to fit the container. */
  data: number[];
  className?: string;
  /** Tailwind bg-* class for each bar. Defaults to a translucent white that reads on gradient surfaces. */
  barClassName?: string;
  /** Gap between bars in px. */
  gap?: number;
  /** Min bar height in px so empty values still register. */
  minHeight?: number;
}

export function Sparkline({ data, className, barClassName = 'bg-white/85', gap = 3, minHeight = 4 }: SparklineProps) {
  if (!data.length) return null;
  const max = Math.max(...data, 1);

  return (
    <div className={cn('flex items-end h-full w-full', className)} style={{ gap }} aria-hidden='true'>
      {data.map((value, i) => (
        <span
          key={i}
          className={cn('flex-1 rounded-sm', barClassName)}
          style={{
            height: `${Math.max((value / max) * 100, (minHeight / 80) * 100)}%`,
            minHeight,
          }}
        />
      ))}
    </div>
  );
}
