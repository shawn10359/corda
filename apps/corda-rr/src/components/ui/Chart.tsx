import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer } from 'recharts';
import { cn } from '@/lib/utils';
import { THEME_COLORS } from '@/lib/theme';

/* ══════════════════════════════════════════════════════════════
   Chart
   ------------------------------------------------------------
   Standard Corda area chart — orange line, soft fill gradient,
   dashed grid, light-gray axis labels, dark tooltip with active
   dot + dashed dropline.

   Used by PortfolioChart (Yield/Deposit). Wrappers handle metric
   selection + Y-axis formatting; this component owns the visual
   style.
   ══════════════════════════════════════════════════════════════ */

const CHART_HEIGHT_DEFAULT = 280;

export interface ChartTooltipPayload {
  value: number;
}

export interface ChartProps<T extends object> {
  data: T[];
  /** Key on each data point that becomes the area's Y value */
  dataKey: keyof T;
  /** Key on each data point that becomes the X axis label (date string) */
  xKey: keyof T;
  /** Format Y-axis tick labels (e.g. v => `$${v}M` or v => `${v}%`) */
  yAxisFormat?: (value: number) => string;
  /** Width reserved for the Y axis labels */
  yAxisWidth?: number;
  /** Header label shown above the value in the tooltip */
  tooltipLabel: string;
  /** Format the value shown inside the tooltip */
  tooltipValueFormat: (value: number) => string;
  /** Pixel height of the chart area */
  height?: number;
  /** Unique gradient id — needed when multiple charts render on one page */
  gradientId?: string;
  /** Max X-axis tick labels to render. Recharts picks an even stride to
   *  land under this — without it a daily series collides at 11px. */
  maxXTicks?: number;
  /** Draw a dashed zero line and let the Y domain go negative. Set for
   *  series that can dip below zero (PnL); leave off for value/deposit
   *  series where a zero line is just noise. */
  allowNegative?: boolean;
  className?: string;
}

function ChartTooltip({ active, payload, label, format }: { active?: boolean; payload?: ChartTooltipPayload[]; label: string; format: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className='bg-[#272626] border border-[#333333] rounded-md p-2 flex flex-col gap-1'>
      <p className='font-display text-body-sm text-[#9e9e9e] whitespace-nowrap'>{label}</p>
      <p className='font-display text-body-lg text-white'>{format(payload[0].value)}</p>
    </div>
  );
}

function ActiveDot({ cx, cy, height }: { cx?: number; cy?: number; height: number }) {
  if (cx == null || cy == null) return null;
  return (
    <g>
      <line x1={cx} y1={cy} x2={cx} y2={height} stroke={THEME_COLORS.textLightGray} strokeWidth={1} strokeDasharray='4 3' />
      <circle cx={cx} cy={cy} r={6} fill='white' stroke={THEME_COLORS.brandOrange} strokeWidth={2} />
      <circle cx={cx} cy={cy} r={3} fill={THEME_COLORS.brandOrange} />
    </g>
  );
}

export function Chart<T extends object>({
  data,
  dataKey,
  xKey,
  yAxisFormat,
  yAxisWidth = 56,
  tooltipLabel,
  tooltipValueFormat,
  height = CHART_HEIGHT_DEFAULT,
  gradientId = 'cordaChartFill',
  maxXTicks = 8,
  allowNegative = false,
  className,
}: ChartProps<T>) {
  // Recharts has no "max ticks" knob — `interval` is a skip-stride, so
  // derive it from the point count.
  const xInterval = Math.max(0, Math.ceil(data.length / maxXTicks) - 1);

  // On a series that crosses zero, a single top→bottom gradient would
  // shade the negative region as if it were positive. Find where zero
  // falls so the stops can split there and the tint hugs the line on
  // both sides.
  const values = allowNegative
    ? data.map((d) => (d as Record<string, unknown>)[dataKey as string]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  const hasNegative = values.some((v) => v < 0);
  const maxV = values.length ? Math.max(...values, 0) : 0;
  const minV = values.length ? Math.min(...values, 0) : 0;
  // Fraction of the plot height that sits above zero. Guarded against a
  // zero-span series (all points exactly 0) to avoid 0/0.
  const span = maxV - minV;
  const zeroOffset = span > 0 ? maxV / span : 1;

  return (
    <div className={cn(className)} style={{ height }}>
      <ResponsiveContainer width='100%' height='100%'>
        <AreaChart data={data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
          <defs>
            {/* Default gradientUnits ("objectBoundingBox") maps these
                stops onto the filled path's own bounding box, which spans
                exactly max→min of the drawn line — so `zeroOffset` lands
                on the zero crossing. */}
            <linearGradient id={gradientId} x1='0' y1='0' x2='0' y2='1'>
              <stop offset='0%' stopColor={THEME_COLORS.brandOrange} stopOpacity={0.12} />
              <stop offset={hasNegative ? `${zeroOffset * 100}%` : '100%'} stopColor={THEME_COLORS.brandOrange} stopOpacity={0} />
              {hasNegative ? <stop offset='100%' stopColor={THEME_COLORS.brandOrange} stopOpacity={0.12} /> : null}
            </linearGradient>
          </defs>
          <CartesianGrid horizontal vertical={false} strokeDasharray='4 3' stroke='rgba(0,0,0,0.03)' />
          <XAxis
            dataKey={xKey as string}
            axisLine={false}
            tickLine={false}
            tick={{
              fontSize: 11,
              fill: THEME_COLORS.textLightGray,
              fontFamily: 'var(--font-delight), sans-serif',
            }}
            dy={8}
            interval={xInterval}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tickFormatter={yAxisFormat}
            tick={{
              fontSize: 11,
              fill: THEME_COLORS.textLightGray,
              fontFamily: 'var(--font-delight), sans-serif',
            }}
            dx={-4}
            width={yAxisWidth}
            domain={allowNegative ? ['auto', 'auto'] : undefined}
          />
          <Tooltip content={<ChartTooltip label={tooltipLabel} format={tooltipValueFormat} />} cursor={false} />
          {allowNegative && hasNegative ? <ReferenceLine y={0} stroke={THEME_COLORS.textLightGray} strokeDasharray='4 3' /> : null}
          <Area
            type='monotone'
            dataKey={dataKey as string}
            stroke={THEME_COLORS.brandOrange}
            strokeWidth={2}
            fill={`url(#${gradientId})`}
            activeDot={(props: { cx?: number; cy?: number }) => <ActiveDot cx={props.cx} cy={props.cy} height={height} />}
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
