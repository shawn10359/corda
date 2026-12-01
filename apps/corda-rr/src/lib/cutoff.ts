/* ══════════════════════════════════════════════════════════════
   NAV cut-off & rollover — subscription (deposit) timing rules
   ------------------------------------------------------------
   The vault strikes NAV once per business day. A subscription
   confirmed BEFORE the day's cut-off (1:00 PM ET, or 11:00 AM ET on
   early market-close days) is priced at that day's NAV; anything at
   or after the cut-off (or on a weekend) rolls over to the next
   business day's NAV.

   The schedule lives in ./navSchedule, which the curator UI mirrors.
   A deployment with a cut-off interval has no rollover: a deposit
   joins the next interval's batch. Holidays are NOT modelled — the
   rolled-over date is a next-business-day estimate (weekends
   skipped) and is framed as such in the UI.

   Copy shows the cut-off in the viewer's local time zone (with the
   ET reference alongside), since the absolute instant is what
   matters to them. formatNavCutoffLabelEt is the ET fallback for SSR.
   ══════════════════════════════════════════════════════════════ */

import {
  addDaysEt,
  cutoffHourEt,
  EARLY_CLOSE_CUTOFF_HOUR_ET,
  type EtDate,
  etParts,
  etWallClockToInstant,
  formatEtHour,
  formatEtTime,
  intervalCutoffAtOrBefore,
  isBusinessDayEt,
  isEarlyCloseEt,
  NAV_TIME_ZONE,
  STANDARD_CUTOFF_HOUR_ET,
} from '@/lib/navSchedule';
import { runtimeEnv } from '@/lib/runtime-env';

/** ET label for the standard cut-off. */
export const NAV_CUTOFF_LABEL = formatEtHour(STANDARD_CUTOFF_HOUR_ET);
/** Both cut-offs, for copy that is not tied to one day. */
export const NAV_CUTOFF_SCHEDULE_LABEL = `${NAV_CUTOFF_LABEL}, or ${formatEtHour(EARLY_CLOSE_CUTOFF_HOUR_ET)} on early market-close days`;
/** NAV strike time, in America/New_York wall-clock hours (24h). */
const NAV_STRIKE_HOUR_ET = 16; // 4:00 PM

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface NavCutoffInfo {
  /** True when the current ET time is at/after the day's cut-off. */
  isPastCutoff: boolean;
  /** Cut-off in the viewer's zone, e.g. "6:00 PM GMT+1 (1:00 PM ET)". */
  cutoffLabel: string;
  /** Effective NAV date for a deposit confirmed now, e.g. "August 18, 2026". */
  navDateLabel: string;
  /** Banner heading for the review step. */
  title: string;
  /** Banner body for the review step. */
  subtitle: string;
}

/**
 * Minutes between cut-offs in this deployment, from `PUBLIC_TEST_NAV_CUTOFF_INTERVAL_MINUTES`, or null for the
 * daily schedule. The server refuses to start on anything but a positive whole number (entry.server.tsx).
 */
export function cutoffIntervalMinutes(): number | null {
  const minutes = runtimeEnv('PUBLIC_TEST_NAV_CUTOFF_INTERVAL_MINUTES');
  return minutes ? Number(minutes) : null;
}

const formatEtHourLocal = (date: EtDate, hourEt: number, timeZone?: string, withDate = false) =>
  formatInstantLocal(etWallClockToInstant(date, hourEt), timeZone, withDate);

/**
 * Format an instant's wall-clock time in `timeZone`, e.g. "10:00 AM PDT (1:00 PM ET)". With `withDate`, each side
 * also carries its own calendar date, e.g. "1:00 PM PDT, August 18, 2026 (4:00 PM ET, August 18, 2026)". Returns
 * the ET side alone when the viewer's wall clock matches ET.
 */
function formatInstantLocal(instant: number, timeZone?: string, withDate = false): string {
  const fmt = (opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      ...opts,
    }).format(instant);
  const withCalendarDate = (tz?: string) =>
    withDate
      ? `, ${new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        }).format(instant)}`
      : '';
  const et = `${formatEtTime(instant)}${withCalendarDate(NAV_TIME_ZONE)}`;
  if (fmt({ timeZone }) === fmt({ timeZone: NAV_TIME_ZONE })) return et;
  return `${fmt({ timeZone })} ${zoneAbbreviation(instant, timeZone)}${withCalendarDate(timeZone)} (${et})`;
}

/** en-US names US zones (PDT) but only offsets Europe's; en-GB names those (BST, CET, CEST). */
function zoneAbbreviation(instant: number, timeZone?: string): string {
  const name = (locale: string) =>
    new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' }).formatToParts(instant).find((p) => p.type === 'timeZoneName')?.value ?? '';
  const us = name('en-US');
  if (!/^GMT[+-]/.test(us)) return us;
  const gb = name('en-GB');
  return /^GMT[+-]/.test(gb) ? us : gb;
}

const formatCutoffLocal = (date: EtDate, timeZone?: string) => formatEtHourLocal(date, cutoffHourEt(date), timeZone);

/**
 * Cut-off label for `now`'s ET date, in the viewer's time zone. `timeZone`
 * defaults to the runtime's zone — call it in the browser, not during SSR.
 */
export function formatNavCutoffLabel(now: Date = new Date(), timeZone?: string): string {
  return formatCutoffLocal(etParts(now), timeZone);
}

/** ET-only cut-off label for `now`'s ET date, e.g. "11:00 AM ET" on an early-close day. */
export function formatNavCutoffLabelEt(now: Date = new Date()): string {
  return formatEtHour(cutoffHourEt(etParts(now)));
}

const formatNavDate = ({ year, month, day }: EtDate) => `${MONTHS[month - 1]} ${day}, ${year}`;

/**
 * Timing details for a subscription confirmed at `now`. Pass every argument explicitly in tests; they default to
 * the browser's clock and zone and to this deployment's `cutoffIntervalMinutes`.
 */
export function getNavCutoffInfo(
  now: Date = new Date(),
  timeZone?: string,
  vtokenLabel = 'EPIC',
  intervalMinutes: number | null = cutoffIntervalMinutes()
): NavCutoffInfo {
  if (intervalMinutes !== null) {
    const nextCutoff = intervalCutoffAtOrBefore(now.getTime(), intervalMinutes) + intervalMinutes * 60_000;
    const cutoffLabel = formatInstantLocal(nextCutoff, timeZone);
    return {
      isPastCutoff: false,
      cutoffLabel,
      navDateLabel: formatNavDate(etParts(nextCutoff)),
      title: 'Final price is set after market close',
      subtitle: `Cut-offs run every ${intervalMinutes} minutes. Confirm before the ${cutoffLabel} cut-off to be included in its batch. The price and ${vtokenLabel} amount shown are indicative only, and the price update used to settle the transaction may differ. Deposits cannot be canceled, amended or revoked once confirmed.`,
    };
  }

  const today = etParts(now);
  const isPastCutoff = today.hour * 60 + today.minute >= cutoffHourEt(today) * 60;

  let effective: EtDate = isPastCutoff ? addDaysEt(today, 1) : today;
  while (!isBusinessDayEt(effective)) {
    effective = addDaysEt(effective, 1);
  }

  const navDateLabel = formatNavDate(effective);

  const cutoffLabel = formatCutoffLocal(today, timeZone);
  const strikeLabel = formatEtHourLocal(today, NAV_STRIKE_HOUR_ET, timeZone, true);
  // The day this deposit rolls to closes early: say so, since its cut-off differs from today's.
  const earlyCloseNote =
    isPastCutoff && isEarlyCloseEt(effective)
      ? ` ${navDateLabel} is an early market-close day, with its cut-off at ${formatCutoffLocal(effective, timeZone)}.`
      : '';

  const title = isPastCutoff ? "Rolls over to the next business day's price update" : 'Final price is set after market close';
  const subtitle = isPastCutoff
    ? `Today's ${cutoffLabel} cut-off has passed. This deposit will be priced at the next business day's price update (est. ${navDateLabel}).${earlyCloseNote}`
    : `Confirm before the ${cutoffLabel} cut-off to be included in today's price update (${navDateLabel}). Deposits after the cut-off roll over to the next business day's price update. The price update is calculated based on today's market close at ${strikeLabel}, so the price and ${vtokenLabel} amount shown are indicative only, and the price update used to settle the transaction may differ. Deposits cannot be canceled, amended or revoked once confirmed.`;

  return { isPastCutoff, cutoffLabel, navDateLabel, title, subtitle };
}
