import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '@/lib/utils';
import type { PnlChartAxis, PnlChartBand, PnlChartRow } from '@/lib/pnlChart';

/* ══════════════════════════════════════════════════════════════
   StepLineChart
   ------------------------------------------------------------
   Stepped line on a real calendar axis, for series that are posted
   at discrete moments and hold flat in between — the daily NAV
   strike behind cumulative PnL being the case it was built for.

   Differences from the general-purpose `Chart` next to it, all of
   them consequences of that:

     • `stepAfter`, not `monotone`. A smooth curve between two NAV
       pushes draws intra-day drift that never happened.
     • Numeric time X axis, not a category axis. A category axis
       spaces a Fri→Mon gap the same as Tue→Wed, which hides the
       weekend entirely.
     • Shaded bands over stretches with no post, so those gaps read
       as "nothing was published" rather than "nothing happened".
     • No area fill — the step corners are the signal, and a fill
       under them reads as volume.

   Colours are `rgb(var(--token))` strings pointing at the theme
   custom properties in `app/styles/globals.css`, so the chart
   follows `[data-theme]` with no JS theme read and no hydration
   mismatch. Do not substitute hex literals here.
   ═══════════════════════════════════════════════════════════════ */

const CHART_HEIGHT_DEFAULT = 280;

const COLOR = {
  line: 'rgb(var(--accent-primary-orange))',
  grid: 'rgb(var(--lines-base))',
  band: 'rgb(var(--surface-sublabel))',
  tick: 'rgb(var(--text-tertiary))',
  zero: 'rgb(var(--text-tertiary))',
  tickNow: 'rgb(var(--text-primary))',
  markerFill: 'rgb(var(--surface-primary-panel))',
} as const;

const TICK_FONT = {
  fontSize: 11,
  fontFamily: 'var(--font-delight), sans-serif',
} as const;

/** ms → "27 Jul". UTC because the series' dates are UTC calendar days;
 *  formatting them locally would slide labels a day in western zones. */
function formatAxisDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export interface StepLineChartProps {
  /** Ascending by `t`. Produced by `buildWindow` in `src/lib/pnlChart.ts`. */
  rows: PnlChartRow[];
  /** X axis extent, `[windowStart, now]`. */
  domain: [number, number];
  /** Explicit tick positions; the one equal to `nowMs` renders as "Now". */
  ticks: number[];
  nowMs: number;
  /** Stretches with no posted value, drawn as vertical shading. */
  bands: PnlChartBand[];
  /** Y extent and gridlines, from `buildWindow`. */
  yAxis: PnlChartAxis;
  /** Format Y-axis tick labels. */
  yFormat: (value: number) => string;
  /** Format the value inside the tooltip. */
  tooltipValueFormat: (value: number) => string;
  height?: number;
  className?: string;
}

interface TooltipEntry {
  value: number;
  payload: PnlChartRow;
}

function StepTooltip({ active, payload, nowMs, format }: { active?: boolean; payload?: TooltipEntry[]; nowMs: number; format: (v: number) => string }) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  // The terminus carries the last posted value forward rather than being
  // its own reading — label it so nobody reads it as a fresh NAV strike.
  const heading = row.t === nowMs && row.kind === 'now' ? `Now · last posted ${formatAxisDate(row.t)}` : formatAxisDate(row.t);
  return (
    <div className='bg-surface-popup border border-lines-base rounded-md p-2 flex flex-col gap-1'>
      <p className='font-display text-body-sm text-text-tertiary whitespace-nowrap'>{heading}</p>
      <p className='font-display text-body-lg text-text-primary'>{format(row.v)}</p>
    </div>
  );
}

/** One marker per real NAV post; the terminus gets the mock's hollow
 *  "you are here" ring. Carried-in edge rows draw nothing — there was no
 *  post at the window boundary, only a value being restated. */
function PostDot({ cx, cy, payload }: { cx?: number; cy?: number; payload?: PnlChartRow }) {
  if (cx == null || cy == null || !payload) return null;
  if (payload.kind === 'edge') return null;
  if (payload.kind === 'now') {
    return <circle cx={cx} cy={cy} r={5} fill={COLOR.markerFill} stroke={COLOR.line} strokeWidth={2} />;
  }
  return <circle cx={cx} cy={cy} r={2.5} fill={COLOR.line} />;
}

function AxisTick({ x, y, payload, nowMs }: { x?: number; y?: number; payload?: { value: number }; nowMs: number }) {
  if (x == null || y == null || !payload) return null;
  const isNow = payload.value === nowMs;
  return (
    <text x={x} y={y} dy={12} textAnchor='middle' fill={isNow ? COLOR.tickNow : COLOR.tick} fontWeight={isNow ? 500 : 400} {...TICK_FONT}>
      {isNow ? 'Now' : formatAxisDate(payload.value)}
    </text>
  );
}

export function StepLineChart({
  rows,
  domain,
  ticks,
  nowMs,
  bands,
  yAxis,
  yFormat,
  tooltipValueFormat,
  height = CHART_HEIGHT_DEFAULT,
  className,
}: StepLineChartProps) {
  return (
    <div className={cn(className)} style={{ height }}>
      <ResponsiveContainer width='100%' height='100%'>
        <LineChart data={rows} margin={{ top: 8, right: 16, left: -8, bottom: 0 }}>
          {/* Bands first so the grid, line and markers all sit above them. */}
          {bands.map((band) => (
            <ReferenceArea
              key={`${band.start}-${band.end}`}
              x1={band.start}
              x2={band.end}
              fill={COLOR.band}
              fillOpacity={0.45}
              strokeOpacity={0}
              ifOverflow='hidden'
            />
          ))}
          <CartesianGrid horizontal vertical={false} stroke={COLOR.grid} />
          <XAxis
            type='number'
            dataKey='t'
            scale='time'
            domain={domain}
            ticks={ticks}
            axisLine={false}
            tickLine={false}
            tick={<AxisTick nowMs={nowMs} />}
            dy={8}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tickFormatter={yFormat}
            tick={{ ...TICK_FONT, fill: COLOR.tick }}
            dx={-4}
            width={64}
            domain={yAxis.domain}
            ticks={yAxis.ticks}
          />
          <Tooltip content={<StepTooltip nowMs={nowMs} format={tooltipValueFormat} />} cursor={{ stroke: COLOR.grid, strokeWidth: 1 }} />
          {/* Break-even, drawn only when the window actually crosses it —
              on an all-positive series it would just be a second axis. */}
          {yAxis.domain[0] < 0 && yAxis.domain[1] > 0 ? <ReferenceLine y={0} stroke={COLOR.zero} strokeDasharray='4 3' /> : null}
          <Line type='stepAfter' dataKey='v' stroke={COLOR.line} strokeWidth={2} isAnimationActive={false} dot={<PostDot />} activeDot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
