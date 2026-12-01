import {
  addDaysEt,
  cutoffInstantEt,
  EARLY_CLOSE_CUTOFF_HOUR_ET,
  type EtDate,
  etParts,
  formatEtHour,
  formatEtTime,
  intervalCutoffAtOrBefore,
  isBusinessDayEt,
  isEarlyCloseEt,
  NAV_TIME_ZONE,
  STANDARD_CUTOFF_HOUR_ET,
} from './navSchedule';

// Cut-offs follow the investor NAV schedule (navSchedule.ts, mirrored from
// corda-rr): 1 PM New York time on weekdays and 11 AM on early market-close
// days, or the deployment's cut-off interval. Neither application models holidays.
export const SETTLEMENT_TIME_ZONE = NAV_TIME_ZONE;

/** The cutoff schedule in words, e.g. '1:00 PM ET, or 11:00 AM ET on early-close days'. */
export function settlementCutoffSchedule(intervalMinutes: number | null) {
  return intervalMinutes === null
    ? `${formatEtHour(STANDARD_CUTOFF_HOUR_ET)}, or ${formatEtHour(EARLY_CLOSE_CUTOFF_HOUR_ET)} on early-close days`
    : `every ${intervalMinutes} minutes`;
}

export interface SettlementCycle {
  /** The cutoff before lastCutoff, where the latest Pending window opens. */
  previousCutoff: number;
  lastCutoff: number;
  nextCutoff: number;
  /** Minutes between cutoffs, or null on the daily schedule. */
  intervalMinutes: number | null;
}

const cutoffFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SETTLEMENT_TIME_ZONE,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

const easternDate = (timestamp: number): EtDate => {
  const { year, month, day } = etParts(timestamp);
  return { year, month, day };
};

function previousBusinessDay(day: EtDate) {
  let previous = addDaysEt(day, -1);
  while (!isBusinessDayEt(previous)) previous = addDaysEt(previous, -1);
  return previous;
}

export function getSettlementCycle(now: number, intervalMinutes: number | null): SettlementCycle {
  if (intervalMinutes !== null) {
    const lastCutoff = intervalCutoffAtOrBefore(now, intervalMinutes);
    const intervalMs = intervalMinutes * 60_000;
    return {
      previousCutoff: lastCutoff - intervalMs,
      lastCutoff,
      nextCutoff: lastCutoff + intervalMs,
      intervalMinutes,
    };
  }
  let last = easternDate(now);
  let next = last;
  while (!isBusinessDayEt(last) || cutoffInstantEt(last) > now) {
    last = addDaysEt(last, -1);
  }
  while (!isBusinessDayEt(next) || cutoffInstantEt(next) <= now) {
    next = addDaysEt(next, 1);
  }
  return {
    previousCutoff: cutoffInstantEt(previousBusinessDay(last)),
    lastCutoff: cutoffInstantEt(last),
    nextCutoff: cutoffInstantEt(next),
    intervalMinutes,
  };
}

export function hasReachedSettlementCutoff(submittedAt: string | null | undefined, cycle: SettlementCycle) {
  // At exactly the cutoff a new subscription belongs to the following batch.
  // Unknown timestamps stay visible in Pending (All), but cannot be approved.
  const submitted = Date.parse(submittedAt ?? '');
  return Number.isFinite(submitted) && submitted < cycle.lastCutoff;
}

// Windows run from one cutoff to the next, so they are shorter or longer than
// 24 hours next to an early close or a weekend, and never gap or overlap.
export function isInLatestSettlementWindow(submittedAt: string | null | undefined, cycle: SettlementCycle) {
  const submitted = Date.parse(submittedAt ?? '');
  return Number.isFinite(submitted) && submitted >= cycle.previousCutoff && submitted < cycle.lastCutoff;
}

export function formatSettlementCutoff(timestamp: number) {
  return cutoffFormatter.format(timestamp);
}

/** ET time of a cutoff, e.g. '1:00 PM ET', or '11:00 AM ET' on an early-close day. */
export function settlementCutoffLabel(cutoff: number) {
  return formatEtTime(cutoff);
}

/** Whether the cycle's next cutoff is an early close, which only the daily schedule has. */
export function isEarlyCloseCutoff(cycle: SettlementCycle) {
  return cycle.intervalMinutes === null && isEarlyCloseEt(easternDate(cycle.nextCutoff));
}

export function settlementCountdown(nextCutoff: number, now: number) {
  const minutes = Math.max(0, Math.ceil((nextCutoff - now) / 60_000));
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', `${minutes % 60}m`].filter(Boolean).join(' ');
}
