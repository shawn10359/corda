/* ══════════════════════════════════════════════════════════════
   PNL CHART WINDOWING
   ------------------------------------------------------------
   Turns the day-by-day cumulative PnL series from
   `/api/investor-pnl` (see `src/lib/indexer/pnlSeries.ts`) into
   everything `StepLineChart` needs to draw one range: plotted rows
   on a real time axis, shaded bands over days with no NAV post,
   axis ticks, and the window's PnL delta for the header badge.

   Two things make this more than a `filter`:

     • The series only carries business days. On a calendar X axis a
       weekend is a real two-day gap, and the line has to hold flat
       across it rather than sprout invented points — so gaps become
       shaded BANDS, not data.

     • A window that starts mid-series would otherwise begin at the
       first post inside it, leaving the line hanging in mid-air.
       The last post at or before the cutoff is carried in at the
       window edge so the line always starts flush with the left
       axis.

   Pure and side-effect free — `nowMs` is injected rather than read
   from the clock, so every case here is unit-testable.
   ═══════════════════════════════════════════════════════════════ */

import type { PnlSeriesPoint } from '@/lib/indexer/pnlSeries';
import type { InvestorPnlWindows } from '@/lib/indexer/pnl';

/** `Y` rather than an "all time" range: `/api/investor-pnl` serves at
 *  most the indexer's largest window, 365 days, so nothing longer can be
 *  drawn. An investor with under a year of history still sees all of it
 *  under `Y`, because the indexer clamps a window to the earliest
 *  snapshot. */
export type PnlChartRange = 'W' | 'M' | 'Y';

const DAY_MS = 86_400_000;

/** Fallback lookback per range, in days, used ONLY when the indexer's
 *  own window is unavailable — see `resolveStart`. These are calendar
 *  approximations of the indexer's rules, not the rules themselves; the
 *  indexer's `W` is five BUSINESS days, which is why nothing here is
 *  allowed to drive the plot while a real `startDate` exists. `Y` is
 *  unbounded — it starts at the first point the series carries. */
const RANGE_DAYS: Record<PnlChartRange, number> = {
  W: 7,
  M: 30,
  Y: Number.POSITIVE_INFINITY,
};

/** Indexer window that lines up with each range, for the badge. Keyed by
 *  the field name on `InvestorPnlWindows`, not the wire value
 *  `PnlWindowKey` carries.
 *
 *  `Y` is deliberately absent. Its badge is the delta across the drawn
 *  line, which starts at the investor's first point in the fetched
 *  series; `last365Days.pnlUsd` is measured from the indexer's own
 *  365-day boundary instead, and the two disagree for anyone with under
 *  a year of history. */
const RANGE_WINDOW_KEY: Partial<Record<PnlChartRange, keyof InvestorPnlWindows>> = {
  W: 'last5BusinessDays',
  M: 'last30Days',
};

/** Roughly how many horizontal gridlines to aim for. */
const TARGET_Y_TICKS = 4;

/** X-axis tick stride. The mock ticks weekly. */
const TICK_STRIDE_MS = 7 * DAY_MS;

/** A stride tick closer than this to `now` would collide with the
 *  "Now" label, so it's dropped. */
const TICK_MIN_GAP_MS = 4 * DAY_MS;

/** Where a plotted row came from. Only `post` rows are real NAV pushes
 *  and get a marker; `edge` and `now` restate the nearest posted value
 *  so the line spans the full axis. */
export type PnlChartRowKind = 'post' | 'edge' | 'now';

export interface PnlChartRow {
  /** ms-since-epoch. */
  t: number;
  /** The plotted number at `t` — cumulative PnL or position value
   *  depending on which `PnlValueAccessor` built this row. Can be
   *  negative for a PnL row; a value row is never negative in practice. */
  v: number;
  kind: PnlChartRowKind;
}

/** Half-open [start, end) range of wall-clock time with no NAV post. */
export interface PnlChartBand {
  start: number;
  end: number;
}

export interface PnlChartAxis {
  domain: [number, number];
  ticks: number[];
}

export interface PnlChartWindow {
  /** Ascending by `t`. Empty only when the series itself is empty. */
  rows: PnlChartRow[];
  /** [windowStart, now] — the X axis domain. */
  domain: [number, number];
  bands: PnlChartBand[];
  /** Ascending; the last entry is always `nowMs`. */
  ticks: number[];
  /** Y extent and gridline positions. */
  yAxis: PnlChartAxis;
}

/** "2026-07-27" → ms at UTC midnight, or NaN if unparseable. */
function dateToMs(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`);
}

/** UTC midnight at or before `ms`. */
function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** Which number on `PnlSeriesPoint` a row's `v` comes from. Defaults to
 *  `cumulativePnlUsd` everywhere below (see `PNL_VALUE`) — pass
 *  `(p) => p.valueUsd` to plot position value instead. `PortfolioChart`
 *  deliberately reads different accessors for its chart line (value) and
 *  its headline figure / window badge (PnL) off the very same series. */
export type PnlValueAccessor = (point: PnlSeriesPoint) => number;

const PNL_VALUE: PnlValueAccessor = (p) => p.cumulativePnlUsd;

/** Series → rows, dropping anything with an unparseable date or a
 *  non-finite `valueOf(point)`. Assumes the caller's series is already
 *  ascending, as the endpoint documents. */
function toRows(points: readonly PnlSeriesPoint[], valueOf: PnlValueAccessor): PnlChartRow[] {
  const rows: PnlChartRow[] = [];
  for (const p of points) {
    const t = dateToMs(p.date);
    const v = valueOf(p);
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    rows.push({ t, v, kind: 'post' });
  }
  return rows.sort((a, b) => a.t - b.t);
}

/**
 * Days between two posts that carry no NAV — weekends, holidays, or an
 * indexer outage; the series can't tell them apart and doesn't need to.
 * A trailing band covers the stretch from the last post to `nowMs`, so a
 * stale series reads as visibly stale instead of quietly flat.
 */
function bandsBetween(rows: PnlChartRow[], nowMs: number): PnlChartBand[] {
  const bands: PnlChartBand[] = [];
  for (let i = 1; i < rows.length; i++) {
    const from = startOfDay(rows[i - 1].t) + DAY_MS;
    const to = startOfDay(rows[i].t);
    if (to > from) bands.push({ start: from, end: to });
  }
  const last = rows[rows.length - 1];
  if (last) {
    const from = startOfDay(last.t) + DAY_MS;
    if (nowMs > from) bands.push({ start: from, end: nowMs });
  }
  return bands;
}

/** Trim bands to the visible domain, dropping any that fall outside it. */
function clipBands(bands: PnlChartBand[], [from, to]: [number, number]): PnlChartBand[] {
  const clipped: PnlChartBand[] = [];
  for (const b of bands) {
    const start = Math.max(b.start, from);
    const end = Math.min(b.end, to);
    if (end > start) clipped.push({ start, end });
  }
  return clipped;
}

/** Rounded step at or above `raw`, from the 1 / 2 / 2.5 / 5 × 10ⁿ ladder
 *  — the steps people read off an axis without doing arithmetic. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalised = raw / magnitude;
  const step = normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 2.5 ? 2.5 : normalised <= 5 ? 5 : 10;
  return step * magnitude;
}

/**
 * Y extent and gridlines. Recharts' own `["auto","auto"]` ticks land on
 * the data's exact min/max ($3.80, $4.75, $5.70…), which is unreadable;
 * this pads the range slightly and puts the gridlines on round money.
 */
function yAxisFor(rows: PnlChartRow[]): PnlChartAxis {
  const values = rows.map((r) => r.v);
  const min = values.length > 0 ? Math.min(...values) : 0;
  const max = values.length > 0 ? Math.max(...values) : 0;
  // A dead-flat series has no range to pad against — give it one so the
  // line sits mid-plot instead of welded to an edge.
  const spread = max - min || Math.max(Math.abs(max) * 0.1, 0.5);
  const pad = spread * 0.08;
  const lo = min - pad;
  const hi = max + pad;

  const step = niceStep((hi - lo) / TARGET_Y_TICKS);
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) {
    // Re-round each step: repeated addition of e.g. 0.1 drifts.
    ticks.push(Number(t.toFixed(6)));
  }
  return { domain: [lo, hi], ticks };
}

/** Weekly ticks across the domain, always ending at `now`. */
function ticksFor(domain: [number, number]): number[] {
  const [start, now] = domain;
  const ticks: number[] = [];
  for (let t = start; t < now; t += TICK_STRIDE_MS) ticks.push(t);
  // Drop the last stride tick when "Now" would sit on top of it.
  while (ticks.length > 0 && now - ticks[ticks.length - 1] < TICK_MIN_GAP_MS) {
    ticks.pop();
  }
  ticks.push(now);
  return ticks;
}

/**
 * Everything needed to draw `range` of `points` as of `nowMs`.
 *
 * The returned `rows` are not the raw series: a carry-in row may be
 * synthesised at the window edge, and a terminal row is always added at
 * `nowMs` holding the last posted value. Neither invents a number — both
 * restate the most recently plotted one, which is what applies over that
 * stretch regardless of whether `valueOf` reads PnL or position value.
 */
/**
 * Left edge of the plotted window, in ms.
 *
 * Prefers the indexer's own `startDate` for the window this range maps
 * to — the same field `sliceToWindow` uses server-side. Keeping one
 * definition of "where does this window begin" is the point: the drawn
 * span and the badge beside it then always describe the same period,
 * instead of the plot showing 7 calendar days under a badge reporting
 * 5 business days.
 *
 * Falls back to a calendar lookback only when there is no window to read
 * — the indexer is unreachable, or the range is `Y`, which has no window
 * of its own (see `RANGE_WINDOW_KEY`).
 */
function resolveStart(range: PnlChartRange, windows: InvestorPnlWindows | null | undefined, nowMs: number, earliest: number): number {
  const key = RANGE_WINDOW_KEY[range];
  const summary = key ? windows?.[key] : undefined;
  if (summary?.available && summary.startDate !== null) {
    const t = dateToMs(summary.startDate);
    if (Number.isFinite(t)) return t;
  }
  const days = RANGE_DAYS[range];
  return Number.isFinite(days) ? nowMs - days * DAY_MS : earliest;
}

/**
 * Whether a bounded range (`W`, `M`) begins before the investor held
 * anything: no post falls before the window start, so the series' first
 * post is their first-ever snapshot. That inference holds because the
 * route always fetches the indexer's largest window (365 days), which
 * reaches further back than either bounded range — a longer-standing
 * investor always has a post to carry in instead.
 */
function isFromInception(all: readonly PnlChartRow[], range: PnlChartRange, start: number): boolean {
  return Number.isFinite(RANGE_DAYS[range]) && all.length > 0 && all[0].t >= start;
}

/**
 * `valueOf` picks which number on each point gets plotted — defaults to
 * cumulative PnL (`PNL_VALUE`); pass `(p) => p.valueUsd` for a position-
 * value line instead. Only the plotted `v` (and the Y axis built from it)
 * changes; the X-axis windowing, banding and carry-in logic is identical
 * either way, since both numbers live on the same underlying daily point.
 */
export function buildWindow(
  points: readonly PnlSeriesPoint[],
  range: PnlChartRange,
  nowMs: number,
  windows?: InvestorPnlWindows | null,
  valueOf: PnlValueAccessor = PNL_VALUE
): PnlChartWindow {
  const all = toRows(points, valueOf);
  if (all.length === 0) {
    // No series to anchor `Y` to, so it borrows the 30-day span purely
    // to give the empty plot a sane axis.
    const start = resolveStart(range, windows, nowMs, nowMs - 30 * DAY_MS);
    const domain: [number, number] = [start, nowMs];
    return {
      rows: [],
      domain,
      bands: [],
      ticks: ticksFor(domain),
      yAxis: yAxisFor([]),
    };
  }

  // `Y` starts at the first post; a bounded range starts at the
  // indexer's own window start even when that predates the series, so
  // the axis span always matches the label on the pill.
  const resolved = resolveStart(range, windows, nowMs, all[0].t);
  const fromInception = isFromInception(all, range, resolved);
  // A new investor's indexer window is clamped to their first snapshot,
  // which would shrink a "1M" axis to a day or two. Widen it back to the
  // full lookback; the stretch before the first post is drawn at zero.
  const start = fromInception ? Math.min(resolved, nowMs - RANGE_DAYS[range] * DAY_MS) : resolved;

  const inWindow = all.filter((r) => r.t >= start);
  const rows: PnlChartRow[] = [];

  // Carry-in: the last post at or before the window edge, restated at
  // the edge itself so the line starts flush with the left axis. With
  // no post before the edge there was no position yet, so the edge
  // holds zero — nothing invested, nothing made — and the line steps up
  // on the first post.
  const carry = all.filter((r) => r.t < start).pop();
  if (carry) rows.push({ t: start, v: carry.v, kind: 'edge' });
  else if (fromInception && start < all[0].t) rows.push({ t: start, v: 0, kind: 'edge' });
  rows.push(...inWindow);

  // Terminus at "now" — with `stepAfter` this draws the flat tail from
  // the last NAV push to the right edge.
  const last = rows[rows.length - 1];
  if (last && last.t < nowMs) rows.push({ t: nowMs, v: last.v, kind: 'now' });

  const domain: [number, number] = [rows[0]?.t ?? start, nowMs];
  return {
    rows,
    domain,
    // Bands are derived from the REAL posts and then clipped, not from
    // `rows`: a carry-in row sits at the cutoff rather than on a day
    // anything was posted, so banding `rows` would miss the no-post days
    // between the carried post and the first one inside the window.
    bands: clipBands(bandsBetween(all, nowMs), domain),
    ticks: ticksFor(domain),
    yAxis: yAxisFor(rows),
  };
}

/**
 * The window's PnL delta, in UI USDC, for the header badge. Always PnL —
 * unlike `buildWindow`, this has no `valueOf` param, since "value went up
 * $50 this month" would be misleading if $50 of that was a fresh deposit
 * rather than a gain.
 *
 * Prefers the indexer's own window: it's computed from start/end daily
 * snapshots plus flows settled inside the window, so a deposit made
 * mid-window doesn't get counted as profit. Falls back to last − first
 * across the drawn rows when that window is unavailable — and for `Y`,
 * which has no window of its own. Returns null when there's nothing
 * to compare.
 *
 * Also falls back when the window reaches back past the investor's first
 * post. The indexer clamps such a window to that first snapshot, so its
 * figure leaves out whatever moved on day one; the drawn line starts
 * from zero instead (see `buildWindow`), so its last − first is the
 * whole cumulative PnL, matching the headline.
 */
export function windowDelta(
  points: readonly PnlSeriesPoint[],
  range: PnlChartRange,
  windows: InvestorPnlWindows | null | undefined,
  nowMs: number
): number | null {
  const key = RANGE_WINDOW_KEY[range];
  const indexed = key ? windows?.[key] : undefined;
  if (indexed?.available && indexed.pnlUsd !== null) {
    const all = toRows(points, PNL_VALUE);
    const start = resolveStart(range, windows, nowMs, all[0]?.t ?? nowMs);
    if (!isFromInception(all, range, start)) return indexed.pnlUsd;
  }

  const { rows } = buildWindow(points, range, nowMs, windows);
  if (rows.length < 2) return null;
  return rows[rows.length - 1].v - rows[0].v;
}

/** Latest cumulative PnL across the whole series — the headline figure,
 *  which is range-independent. Null when the series is empty. */
export function latestPnl(points: readonly PnlSeriesPoint[]): number | null {
  const rows = toRows(points, PNL_VALUE);
  return rows.length > 0 ? rows[rows.length - 1].v : null;
}
