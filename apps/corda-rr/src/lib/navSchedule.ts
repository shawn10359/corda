/* ══════════════════════════════════════════════════════════════
   NAV schedule — daily cut-off hours and the early-close calendar
   ------------------------------------------------------------
   MIRRORED FILE. Identical copies live at:
     apps/corda-rr/src/lib/navSchedule.ts
     apps/curator-ui/src/curator/components/settlement/navSchedule.ts
   Edit both together; each app's tests fail when the copies differ.
   (corda-rr builds from its own folder, so the apps cannot import
   one shared file.)

   Cut-offs fall daily at America/New_York wall-clock hours, so they
   stay correct across EST/EDT, on weekdays only: market holidays are
   NOT modelled. A deployment can instead set a cut-off every N
   minutes, every day, with `config.testCutoffIntervalMinutes` in the
   curator-backend and corda-rr charts.
   ══════════════════════════════════════════════════════════════ */

export const NAV_TIME_ZONE = 'America/New_York';

/** Standard daily cut-off, in America/New_York wall-clock hours (24h). */
export const STANDARD_CUTOFF_HOUR_ET = 13; // 1:00 PM
/** Cut-off on early market-close days (the market closes at 1:00 PM ET). */
export const EARLY_CLOSE_CUTOFF_HOUR_ET = 11; // 11:00 AM

/**
 * Early market-close days, as ET calendar dates (YYYY-MM-DD), in order.
 * Add each year's dates under their own year comment.
 */
export const EARLY_CLOSE_DATES_ET: readonly string[] = [
  // 2026
  '2026-11-27', // Day after Thanksgiving
  '2026-12-24', // Christmas Eve
];

/** A calendar date in ET. `month` is 1-12. */
export interface EtDate {
  year: number;
  month: number;
  day: number;
}

export interface EtParts extends EtDate {
  hour: number; // 0-23
  minute: number;
}

const etCalendar = new Intl.DateTimeFormat('en-US', {
  timeZone: NAV_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** ET calendar date and wall-clock time of an instant. */
export function etParts(instant: Date | number): EtParts {
  const parts = etCalendar.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

/** `date` moved by whole calendar days (negative moves back). */
export function addDaysEt({ year, month, day }: EtDate, days: number): EtDate {
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

const dateKey = ({ year, month, day }: EtDate) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export function isEarlyCloseEt(date: EtDate): boolean {
  return EARLY_CLOSE_DATES_ET.includes(dateKey(date));
}

export function isBusinessDayEt({ year, month, day }: EtDate): boolean {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

/** The cut-off hour (24h, ET) on an ET calendar date. */
export function cutoffHourEt(date: EtDate): number {
  return isEarlyCloseEt(date) ? EARLY_CLOSE_CUTOFF_HOUR_ET : STANDARD_CUTOFF_HOUR_ET;
}

/** The instant (epoch ms) at which the ET wall clock reads `hour`:00 on `date`. */
export function etWallClockToInstant({ year, month, day }: EtDate, hour: number): number {
  // Resolve each date's own UTC offset, so DST changes stay correct.
  const guess = Date.UTC(year, month - 1, day, hour);
  const et = etParts(guess);
  return guess - (Date.UTC(et.year, et.month - 1, et.day, et.hour, et.minute) - guess);
}

/** The cut-off instant (epoch ms) on an ET calendar date. */
export function cutoffInstantEt(date: EtDate): number {
  return etWallClockToInstant(date, cutoffHourEt(date));
}

/** ET label for a wall-clock time, e.g. 13 → "1:00 PM ET", or (13, 15) → "1:15 PM ET". */
export function formatEtHour(hour: number, minute = 0): string {
  return `${((hour + 11) % 12) + 1}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'} ET`;
}

/** ET label for an instant's wall-clock time, e.g. "1:15 PM ET". */
export function formatEtTime(instant: Date | number): string {
  const { hour, minute } = etParts(instant);
  return formatEtHour(hour, minute);
}

/**
 * The latest interval cut-off at or before `now` (epoch ms). Intervals align to the Unix epoch,
 * so a 15-minute interval falls on :00, :15, :30 and :45.
 */
export function intervalCutoffAtOrBefore(now: number, intervalMinutes: number): number {
  const intervalMs = intervalMinutes * 60_000;
  return Math.floor(now / intervalMs) * intervalMs;
}
