import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addDaysEt,
  cutoffHourEt,
  cutoffInstantEt,
  EARLY_CLOSE_DATES_ET,
  etParts,
  formatEtHour,
  intervalCutoffAtOrBefore,
  isBusinessDayEt,
} from '@/lib/navSchedule';

const date = (key: string) => {
  const [year, month, day] = key.split('-').map(Number);
  return { year, month, day };
};

describe('navSchedule', () => {
  it("matches the curator UI's mirrored copy", () => {
    const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    expect(read('../../../curator-ui/src/curator/components/settlement/navSchedule.ts')).toBe(read('./navSchedule.ts'));
  });

  it('lists early-close dates once each, in order, on business days', () => {
    expect([...EARLY_CLOSE_DATES_ET].sort()).toEqual(EARLY_CLOSE_DATES_ET);
    expect(new Set(EARLY_CLOSE_DATES_ET).size).toBe(EARLY_CLOSE_DATES_ET.length);
    for (const key of EARLY_CLOSE_DATES_ET) {
      expect(key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // Round-trips, so the date exists (no 2026-02-30).
      const d = date(key);
      expect(addDaysEt(d, 0)).toEqual(d);
      expect(isBusinessDayEt(d)).toBe(true);
    }
  });

  it('uses 11:00 AM ET on early-close days and 1:00 PM ET otherwise', () => {
    expect(cutoffHourEt(date('2026-11-26'))).toBe(13);
    expect(cutoffHourEt(date('2026-11-27'))).toBe(11);
    expect(cutoffHourEt(date('2026-12-24'))).toBe(11);
    expect(cutoffHourEt(date('2026-12-23'))).toBe(13);
  });

  it('formats ET hours', () => {
    expect(formatEtHour(11)).toBe('11:00 AM ET');
    expect(formatEtHour(12)).toBe('12:00 PM ET');
    expect(formatEtHour(13)).toBe('1:00 PM ET');
    expect(formatEtHour(16)).toBe('4:00 PM ET');
    expect(formatEtHour(9, 5)).toBe('9:05 AM ET');
  });

  it('aligns interval cut-offs to the clock', () => {
    expect(intervalCutoffAtOrBefore(Date.parse('2026-08-18T17:14:59.999Z'), 15)).toBe(Date.parse('2026-08-18T17:00:00Z'));
    expect(intervalCutoffAtOrBefore(Date.parse('2026-08-18T17:15:00Z'), 15)).toBe(Date.parse('2026-08-18T17:15:00Z'));
  });

  it('resolves each cut-off in its own UTC offset across DST changes', () => {
    expect(cutoffInstantEt(date('2026-03-06'))).toBe(Date.parse('2026-03-06T18:00:00Z'));
    expect(cutoffInstantEt(date('2026-03-09'))).toBe(Date.parse('2026-03-09T17:00:00Z'));
    expect(cutoffInstantEt(date('2026-10-30'))).toBe(Date.parse('2026-10-30T17:00:00Z'));
    expect(cutoffInstantEt(date('2026-11-02'))).toBe(Date.parse('2026-11-02T18:00:00Z'));
    expect(cutoffInstantEt(date('2026-11-27'))).toBe(Date.parse('2026-11-27T16:00:00Z'));
  });

  it('reads the ET date and moves across month and year ends', () => {
    // 2027-01-01 01:00 UTC is still 2026-12-31 in New York.
    expect(etParts(Date.parse('2027-01-01T01:00:00Z'))).toEqual({ year: 2026, month: 12, day: 31, hour: 20, minute: 0 });
    expect(addDaysEt(date('2026-12-31'), 1)).toEqual(date('2027-01-01'));
    expect(addDaysEt(date('2026-03-01'), -1)).toEqual(date('2026-02-28'));
    expect(isBusinessDayEt(date('2026-08-22'))).toBe(false);
    expect(isBusinessDayEt(date('2026-08-23'))).toBe(false);
    expect(isBusinessDayEt(date('2026-08-24'))).toBe(true);
  });
});
