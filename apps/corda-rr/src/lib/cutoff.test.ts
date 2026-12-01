import { describe, expect, it } from 'vitest';
import { formatNavCutoffLabel, formatNavCutoffLabelEt, getNavCutoffInfo, NAV_CUTOFF_LABEL, NAV_CUTOFF_SCHEDULE_LABEL } from '@/lib/cutoff';

// August 2026 is EDT (UTC-4); November and December are EST (UTC-5).
// 2026-08-18 is a Tuesday, 08-21 a Friday, 08-22 a Saturday. Times below
// are UTC; the ET conversion is what the cut-off is evaluated against.
const ET = 'America/New_York';

describe('getNavCutoffInfo', () => {
  it("prices at today's NAV before the 1:00 PM ET cut-off", () => {
    // 15:00 UTC = 11:00 EDT on Tuesday → before cut-off
    const info = getNavCutoffInfo(new Date('2026-08-18T15:00:00Z'), ET);
    expect(info.isPastCutoff).toBe(false);
    expect(info.cutoffLabel).toBe(NAV_CUTOFF_LABEL);
    expect(info.navDateLabel).toBe('August 18, 2026');
    expect(info.subtitle).toBe(
      "Confirm before the 1:00 PM ET cut-off to be included in today's price update (August 18, 2026). Deposits after the cut-off roll over to the next business day's price update. The price update is calculated based on today's market close at 4:00 PM ET, August 18, 2026, so the price and EPIC amount shown are indicative only, and the price update used to settle the transaction may differ. Deposits cannot be canceled, amended or revoked once confirmed."
    );
  });

  it('rolls over to the next business day after the cut-off', () => {
    // 18:00 UTC = 14:00 EDT on Tuesday → past cut-off → Wednesday
    const info = getNavCutoffInfo(new Date('2026-08-18T18:00:00Z'), ET);
    expect(info.isPastCutoff).toBe(true);
    expect(info.navDateLabel).toBe('August 19, 2026');
    expect(info.subtitle).toBe(
      "Today's 1:00 PM ET cut-off has passed. This deposit will be priced at the next business day's price update (est. August 19, 2026)."
    );
  });

  it('skips the weekend when the cut-off passes on a Friday', () => {
    // 19:00 UTC = 15:00 EDT on Friday → past cut-off → Monday (skip Sat/Sun)
    const info = getNavCutoffInfo(new Date('2026-08-21T19:00:00Z'));
    expect(info.isPastCutoff).toBe(true);
    expect(info.navDateLabel).toBe('August 24, 2026');
  });

  it('rolls a weekend subscription to Monday even before the cut-off', () => {
    // 15:00 UTC = 11:00 EDT on Saturday → not past cut-off, but weekend
    const info = getNavCutoffInfo(new Date('2026-08-22T15:00:00Z'));
    expect(info.isPastCutoff).toBe(false);
    expect(info.navDateLabel).toBe('August 24, 2026');
  });

  it('treats exactly 1:00 PM ET as past the cut-off', () => {
    // 17:00 UTC = 13:00 EDT exactly
    expect(getNavCutoffInfo(new Date('2026-08-18T16:59:59.999Z')).isPastCutoff).toBe(false);
    expect(getNavCutoffInfo(new Date('2026-08-18T17:00:00Z')).isPastCutoff).toBe(true);
  });

  it('tracks the cut-off instant across the DST change', () => {
    // Friday 2026-10-30 is EDT: 1:00 PM = 17:00 UTC.
    expect(getNavCutoffInfo(new Date('2026-10-30T16:59:00Z')).isPastCutoff).toBe(false);
    expect(getNavCutoffInfo(new Date('2026-10-30T17:00:00Z')).isPastCutoff).toBe(true);
    // Monday 2026-11-02 is EST: 1:00 PM = 18:00 UTC, so 17:00 UTC is noon.
    expect(getNavCutoffInfo(new Date('2026-11-02T17:00:00Z')).isPastCutoff).toBe(false);
    expect(getNavCutoffInfo(new Date('2026-11-02T18:00:00Z')).isPastCutoff).toBe(true);
  });

  it.each([
    ['2026-11-27', 'November 27, 2026', 'November 30, 2026'],
    // Christmas is not modelled as a holiday yet, so the estimate is the next weekday.
    ['2026-12-24', 'December 24, 2026', 'December 25, 2026'],
  ])('moves the cut-off to 11:00 AM ET on the early-close day %s', (date, today, next) => {
    // 16:00 UTC = 11:00 EST.
    const before = getNavCutoffInfo(new Date(`${date}T15:59:59.999Z`), ET);
    expect(before.isPastCutoff).toBe(false);
    expect(before.cutoffLabel).toBe('11:00 AM ET');
    expect(before.navDateLabel).toBe(today);
    expect(before.subtitle).toContain('Confirm before the 11:00 AM ET cut-off');

    const at = getNavCutoffInfo(new Date(`${date}T16:00:00Z`), ET);
    expect(at.isPastCutoff).toBe(true);
    expect(at.navDateLabel).toBe(next);
    expect(at.subtitle).toContain("Today's 11:00 AM ET cut-off has passed");
  });

  it('notes the early cut-off when a deposit rolls to an early-close day', () => {
    // Wednesday 2026-12-23, 14:00 EST → past cut-off → Christmas Eve.
    const info = getNavCutoffInfo(new Date('2026-12-23T19:00:00Z'), ET);
    expect(info.navDateLabel).toBe('December 24, 2026');
    expect(info.subtitle).toBe(
      "Today's 1:00 PM ET cut-off has passed. This deposit will be priced at the next business day's price update (est. December 24, 2026). December 24, 2026 is an early market-close day, with its cut-off at 11:00 AM ET."
    );
    expect(getNavCutoffInfo(new Date('2026-11-26T19:00:00Z'), 'America/Los_Angeles').subtitle).toContain(
      'November 27, 2026 is an early market-close day, with its cut-off at 8:00 AM PST (11:00 AM ET).'
    );
  });

  it("shows the cut-off and NAV strike in the viewer's time zone", () => {
    const info = getNavCutoffInfo(new Date('2026-08-18T15:00:00Z'), 'America/Los_Angeles');
    expect(info.cutoffLabel).toBe('10:00 AM PDT (1:00 PM ET)');
    expect(info.subtitle).toContain('Confirm before the 10:00 AM PDT (1:00 PM ET) cut-off');
    expect(info.subtitle).toContain("today's market close at 1:00 PM PDT, August 18, 2026 (4:00 PM ET, August 18, 2026),");
    expect(getNavCutoffInfo(new Date('2026-11-27T15:00:00Z'), 'America/Los_Angeles').cutoffLabel).toBe('8:00 AM PST (11:00 AM ET)');
  });

  it("shows the viewer's own date for the NAV strike when it falls on another local day", () => {
    // 4:00 PM EDT on 2026-08-18 = 20:00 UTC = 05:00 JST on 2026-08-19.
    const info = getNavCutoffInfo(new Date('2026-08-18T15:00:00Z'), 'Asia/Tokyo');
    expect(info.subtitle).toContain("today's market close at 5:00 AM GMT+9, August 19, 2026 (4:00 PM ET, August 18, 2026),");
  });
});

describe('getNavCutoffInfo with a cut-off interval', () => {
  it("joins the next interval's batch, even after the daily cut-off", () => {
    // 19:07 UTC = 15:07 EDT on Tuesday, past the daily cut-off.
    const info = getNavCutoffInfo(new Date('2026-08-18T19:07:00Z'), ET, 'EPIC', 15);
    expect(info.isPastCutoff).toBe(false);
    expect(info.cutoffLabel).toBe('3:15 PM ET');
    expect(info.navDateLabel).toBe('August 18, 2026');
    expect(info.subtitle).toBe(
      'Cut-offs run every 15 minutes. Confirm before the 3:15 PM ET cut-off to be included in its batch. The price and EPIC amount shown are indicative only, and the price update used to settle the transaction may differ. Deposits cannot be canceled, amended or revoked once confirmed.'
    );
  });

  it('has cut-offs at weekends and dates the batch by its own cut-off', () => {
    // 03:55 UTC Sunday = 23:55 EDT Saturday; the next cut-off is Sunday 00:00 EDT.
    const info = getNavCutoffInfo(new Date('2026-08-23T03:55:00Z'), 'Europe/London', 'EPIC', 15);
    expect(info.cutoffLabel).toBe('5:00 AM BST (12:00 AM ET)');
    expect(info.navDateLabel).toBe('August 23, 2026');
  });
});

describe('formatNavCutoffLabel', () => {
  it('returns the ET label when the viewer is in ET', () => {
    expect(formatNavCutoffLabel(new Date('2026-08-18T15:00:00Z'), ET)).toBe(NAV_CUTOFF_LABEL);
    expect(formatNavCutoffLabel(new Date('2026-08-18T15:00:00Z'), 'America/Toronto')).toBe(NAV_CUTOFF_LABEL);
  });

  it('tracks the ET offset across EST/EDT', () => {
    // August: EDT (UTC-4) → 17:00 UTC. December: EST (UTC-5) → 18:00 UTC.
    expect(formatNavCutoffLabel(new Date('2026-08-18T15:00:00Z'), 'UTC')).toBe('5:00 PM UTC (1:00 PM ET)');
    expect(formatNavCutoffLabel(new Date('2026-12-15T15:00:00Z'), 'UTC')).toBe('6:00 PM UTC (1:00 PM ET)');
    expect(formatNavCutoffLabel(new Date('2026-12-24T15:00:00Z'), 'UTC')).toBe('4:00 PM UTC (11:00 AM ET)');
  });

  it('names European zones and follows their daylight saving as well as ET', () => {
    expect(formatNavCutoffLabel(new Date('2026-08-18T15:00:00Z'), 'Europe/London')).toBe('6:00 PM BST (1:00 PM ET)');
    expect(formatNavCutoffLabel(new Date('2026-12-15T15:00:00Z'), 'Europe/London')).toBe('6:00 PM GMT (1:00 PM ET)');
    expect(formatNavCutoffLabel(new Date('2026-08-18T15:00:00Z'), 'Europe/Paris')).toBe('7:00 PM CEST (1:00 PM ET)');
    expect(formatNavCutoffLabel(new Date('2026-12-15T15:00:00Z'), 'Europe/Paris')).toBe('7:00 PM CET (1:00 PM ET)');
    // US clocks change on 8 March, UK on 29 March: London is four hours ahead of ET in between.
    expect(formatNavCutoffLabel(new Date('2026-03-16T15:00:00Z'), 'Europe/London')).toBe('5:00 PM GMT (1:00 PM ET)');
  });

  it('uses the cut-off on the ET date, even when the viewer is already on the next day', () => {
    // 2026-08-18 23:30 EDT = 2026-08-19 12:30 in Tokyo; the cut-off is 08-18 13:00 EDT = 02:00 JST.
    expect(formatNavCutoffLabel(new Date('2026-08-19T03:30:00Z'), 'Asia/Tokyo')).toBe('2:00 AM GMT+9 (1:00 PM ET)');
  });
});

describe('formatNavCutoffLabelEt', () => {
  it('gives the ET label for the day', () => {
    expect(formatNavCutoffLabelEt(new Date('2026-08-18T15:00:00Z'))).toBe('1:00 PM ET');
    expect(formatNavCutoffLabelEt(new Date('2026-11-27T15:00:00Z'))).toBe('11:00 AM ET');
  });
});

it('names both cut-offs for copy that is not tied to one day', () => {
  expect(NAV_CUTOFF_SCHEDULE_LABEL).toBe('1:00 PM ET, or 11:00 AM ET on early market-close days');
});
