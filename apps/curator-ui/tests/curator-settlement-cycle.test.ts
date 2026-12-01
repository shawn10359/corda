import { describe, expect, it } from 'vitest';

import {
  getSettlementCycle,
  hasReachedSettlementCutoff,
  isEarlyCloseCutoff,
  isInLatestSettlementWindow,
  settlementCountdown,
  settlementCutoffLabel,
  settlementCutoffSchedule,
} from '../src/curator/components/settlement/settlementCycle';
import {
  isCleanBatchRow,
  isSettlementTabRow,
  settlementReadiness,
  settlementRowsFromOrders,
  type SettlementRow,
} from '../src/curator/components/settlement/settlementModel';

const cycleAt = (now: string, intervalMinutes: number | null = null) => getSettlementCycle(Date.parse(now), intervalMinutes);

function request(overrides: Partial<SettlementRow> = {}): SettlementRow {
  return {
    id: 'subscription',
    sequence: 0,
    type: 'Subscribe',
    investor: 'investor',
    proposalAccount: 'proposal',
    amountValue: 125,
    amountLabel: '125 USDC',
    navValue: 0,
    nav: '—',
    status: 'Pending',
    proposalStatus: 'PENDING',
    submittedAt: '2026-09-22T16:59:59.999Z',
    nettedAmountRaw: '0',
    ...overrides,
  };
}

// September is EDT (UTC-4), so 1 PM New York is 17:00 UTC; January, November
// and December are EST (UTC-5), so it is 18:00 UTC. 11 AM EST is 16:00 UTC.
describe('1 PM New York subscription cycles', () => {
  it.each([
    ['2026-09-22T16:59:59.999Z', '2026-09-21T17:00:00Z', '2026-09-22T17:00:00Z'],
    ['2026-09-22T17:00:00Z', '2026-09-22T17:00:00Z', '2026-09-23T17:00:00Z'],
    ['2026-09-22T17:00:00.001Z', '2026-09-22T17:00:00Z', '2026-09-23T17:00:00Z'],
    ['2026-01-20T17:59:59Z', '2026-01-19T18:00:00Z', '2026-01-20T18:00:00Z'],
    ['2026-01-20T18:00:00Z', '2026-01-20T18:00:00Z', '2026-01-21T18:00:00Z'],
    // Friday after cutoff, the weekend, and Monday before cutoff share a cycle.
    ['2026-09-25T20:00:00Z', '2026-09-25T17:00:00Z', '2026-09-28T17:00:00Z'],
    ['2026-09-26T16:00:00Z', '2026-09-25T17:00:00Z', '2026-09-28T17:00:00Z'],
    ['2026-09-28T16:00:00Z', '2026-09-25T17:00:00Z', '2026-09-28T17:00:00Z'],
    // Resolve each cutoff in its own UTC offset across DST changes.
    ['2026-03-08T16:00:00Z', '2026-03-06T18:00:00Z', '2026-03-09T17:00:00Z'],
    ['2026-11-01T16:00:00Z', '2026-10-30T17:00:00Z', '2026-11-02T18:00:00Z'],
    // UTC has rolled over but New York is still on the previous date.
    ['2026-09-23T01:00:00Z', '2026-09-22T17:00:00Z', '2026-09-23T17:00:00Z'],
    ['2027-01-01T01:00:00Z', '2026-12-31T18:00:00Z', '2027-01-01T18:00:00Z'],
    // Early market-close days cut off at 11 AM New York.
    ['2026-11-27T15:59:59.999Z', '2026-11-26T18:00:00Z', '2026-11-27T16:00:00Z'],
    ['2026-11-27T16:00:00Z', '2026-11-27T16:00:00Z', '2026-11-30T18:00:00Z'],
    ['2026-12-24T15:59:59.999Z', '2026-12-23T18:00:00Z', '2026-12-24T16:00:00Z'],
    ['2026-12-24T16:00:00Z', '2026-12-24T16:00:00Z', '2026-12-25T18:00:00Z'],
  ])('finds the last and next cutoff at %s', (now, last, next) => {
    expect(cycleAt(now)).toMatchObject({ lastCutoff: Date.parse(last), nextCutoff: Date.parse(next) });
  });

  it('opens a completed cycle exactly at cutoff, while rolling new requests to tomorrow', () => {
    const before = cycleAt('2026-09-22T16:59:59.999Z');
    const at = cycleAt('2026-09-22T17:00:00Z');
    expect(hasReachedSettlementCutoff('2026-09-22T16:59:59.999Z', before)).toBe(false);
    expect(hasReachedSettlementCutoff('2026-09-22T16:59:59.999Z', at)).toBe(true);
    expect(hasReachedSettlementCutoff('2026-09-22T17:00:00Z', at)).toBe(false);
    expect(hasReachedSettlementCutoff('2026-09-22T17:00:00.001Z', at)).toBe(false);
    expect(hasReachedSettlementCutoff('2026-09-22T17:00:00Z', cycleAt('2026-09-23T17:00:00Z'))).toBe(true);
  });

  it('closes an early-close cycle at 11 AM New York', () => {
    const at = cycleAt('2026-11-27T16:00:00Z');
    expect(hasReachedSettlementCutoff('2026-11-27T15:59:59.999Z', at)).toBe(true);
    expect(hasReachedSettlementCutoff('2026-11-27T16:00:00Z', at)).toBe(false);
  });

  it('keeps Friday after-cutoff and weekend requests waiting until Monday cutoff', () => {
    for (const submitted of ['2026-09-25T17:00:00Z', '2026-09-26T12:00:00Z', '2026-09-27T22:00:00Z']) {
      expect(hasReachedSettlementCutoff(submitted, cycleAt('2026-09-28T16:59:59Z'))).toBe(false);
      expect(hasReachedSettlementCutoff(submitted, cycleAt('2026-09-28T17:00:00Z'))).toBe(true);
    }
  });

  it.each([undefined, null, '', 'invalid', '2027-01-01T00:00:00Z'])('does not approve an unknown or future submission time: %s', (submitted) => {
    expect(hasReachedSettlementCutoff(submitted, cycleAt('2026-09-22T17:00:00Z'))).toBe(false);
  });

  it('labels each cutoff with its own New York time', () => {
    expect(settlementCutoffLabel(Date.parse('2026-09-22T17:00:00Z'))).toBe('1:00 PM ET');
    expect(isEarlyCloseCutoff(cycleAt('2026-09-22T16:00:00Z'))).toBe(false);
    // Thursday after cutoff: the next window closes early on Friday.
    const thanksgiving = cycleAt('2026-11-26T19:00:00Z');
    expect(settlementCutoffLabel(thanksgiving.nextCutoff)).toBe('11:00 AM ET');
    expect(isEarlyCloseCutoff(thanksgiving)).toBe(true);
    expect(settlementCutoffSchedule(null)).toBe('1:00 PM ET, or 11:00 AM ET on early-close days');
  });

  it('shows a nonnegative countdown without rounding down to zero before cutoff', () => {
    const now = Date.parse('2026-09-22T16:59:59Z');
    expect(settlementCountdown(Date.parse('2026-09-22T17:00:00Z'), now)).toBe('1m');
    expect(settlementCountdown(now - 1, now)).toBe('0m');
    expect(settlementCountdown(now + 49 * 60 * 60_000, now)).toBe('2d 1h 0m');
  });
});

describe('SPC cycle views and approval readiness', () => {
  const cycle = cycleAt('2026-09-22T19:00:00Z');

  it('shows only the latest cycle in Pending and every pending request in Pending (All)', () => {
    const rows = [
      request({ id: 'earlier', submittedAt: '2026-09-17T12:00:00Z' }),
      request({ id: 'just-before-window', submittedAt: '2026-09-21T16:59:59.999Z' }),
      request({ id: 'window-start', submittedAt: '2026-09-21T17:00:00Z' }),
      request({ id: 'last-cycle' }),
      request({ id: 'next-cycle', submittedAt: '2026-09-22T17:00:00Z' }),
      request({ id: 'missing-time', submittedAt: undefined }),
      request({ id: 'redemption-in-window', type: 'Redeem', submittedAt: '2026-09-22T12:00:00Z' }),
      request({ id: 'redemption-older', type: 'Redeem', submittedAt: '2026-09-20T12:00:00Z' }),
      request({ id: 'in-batch', batchSnapshotId: 8, depositSnapshotAccount: 'snapshot', snapshotSealed: true }),
      request({ id: 'offramped', status: 'Off-ramped', proposalStatus: 'OFFRAMPED' }),
      request({ id: 'settled', status: 'Settled', proposalStatus: 'SETTLED' }),
    ];
    const ids = (tab: 'pending' | 'pending-all' | 'history') => rows.filter((row) => isSettlementTabRow(row, tab, cycle)).map((row) => row.id);
    expect(ids('pending')).toEqual(['window-start', 'last-cycle', 'redemption-in-window']);
    expect(ids('pending-all')).toEqual([
      'earlier',
      'just-before-window',
      'window-start',
      'last-cycle',
      'next-cycle',
      'missing-time',
      'redemption-in-window',
      'redemption-older',
      'in-batch',
    ]);
    expect(ids('history')).toEqual(['offramped', 'settled']);
  });

  it('keeps unresolved earlier cycles in Pending (All)', () => {
    const row = request({ submittedAt: '2026-09-17T12:00:00Z' });
    expect(isSettlementTabRow(row, 'pending', cycleAt('2026-09-28T15:00:00Z'))).toBe(false);
    expect(isSettlementTabRow(row, 'pending-all', cycleAt('2026-09-28T15:00:00Z'))).toBe(true);
    expect(settlementReadiness(row, cycle)).toEqual({ label: 'Past window', detail: 'Outside current Pending window' });
  });

  it("runs Monday's window from Friday's cutoff, across the weekend", () => {
    const monday = cycleAt('2026-09-28T17:00:00Z');
    expect(monday.previousCutoff).toBe(Date.parse('2026-09-25T17:00:00Z'));
    expect(isInLatestSettlementWindow('2026-09-25T16:59:59.999Z', monday)).toBe(false);
    expect(isInLatestSettlementWindow('2026-09-25T17:00:00Z', monday)).toBe(true);
    expect(isInLatestSettlementWindow('2026-09-26T12:00:00Z', monday)).toBe(true);
    expect(isInLatestSettlementWindow('2026-09-28T16:59:59.999Z', monday)).toBe(true);
    expect(isInLatestSettlementWindow('2026-09-28T17:00:00Z', monday)).toBe(false);
  });

  it.each([
    // The early close itself: Thursday 1 PM to Friday 11 AM (22 hours).
    ['2026-11-27T17:00:00Z', '2026-11-26T18:00:00Z', '2026-11-27T16:00:00Z'],
    // The next business day: Friday 11 AM to Monday 1 PM.
    ['2026-11-30T19:00:00Z', '2026-11-27T16:00:00Z', '2026-11-30T18:00:00Z'],
    ['2026-12-24T17:00:00Z', '2026-12-23T18:00:00Z', '2026-12-24T16:00:00Z'],
    // Christmas is not modelled as a holiday yet: Thursday 11 AM to Friday 1 PM (26 hours).
    ['2026-12-25T19:00:00Z', '2026-12-24T16:00:00Z', '2026-12-25T18:00:00Z'],
  ])('sizes the Pending window next to an early close at %s', (now, opens, closes) => {
    const cycle = cycleAt(now);
    expect(cycle).toMatchObject({ previousCutoff: Date.parse(opens), lastCutoff: Date.parse(closes) });
    expect(isInLatestSettlementWindow(new Date(Date.parse(opens) - 1).toISOString(), cycle)).toBe(false);
    expect(isInLatestSettlementWindow(opens, cycle)).toBe(true);
    expect(isInLatestSettlementWindow(new Date(Date.parse(closes) - 1).toISOString(), cycle)).toBe(true);
    expect(isInLatestSettlementWindow(closes, cycle)).toBe(false);
  });

  it('chains windows end to start, with no gap or overlap, through the year-end early closes', () => {
    let current = cycleAt('2026-11-20T12:00:00Z');
    while (current.lastCutoff < Date.parse('2027-01-05T00:00:00Z')) {
      const following = getSettlementCycle(current.nextCutoff, null);
      expect(following.previousCutoff).toBe(current.lastCutoff);
      expect(following.lastCutoff).toBe(current.nextCutoff);
      current = following;
    }
  });

  it('explains waiting requests, including missing timestamps and incomplete batches', () => {
    expect(settlementReadiness(request({ submittedAt: '2026-09-22T17:00:00Z' }), cycle)).toEqual({
      label: 'Waiting',
      detail: expect.stringContaining('Sep 23, 2026'),
    });
    expect(settlementReadiness(request({ submittedAt: undefined }), cycle)).toEqual({
      label: 'Waiting',
      detail: 'Submission time unavailable',
    });
    expect(settlementReadiness(request({ batchSnapshotId: 8 }), cycle)).toEqual({
      label: 'In batch',
      detail: 'Waiting for batch to seal',
    });
    expect(settlementReadiness(request({ nettedAmountRaw: '1' }), cycle).label).toBe('Waiting');
  });

  it('does not treat a prematurely sealed next-cycle subscription as ready', () => {
    const row = request({ submittedAt: '2026-09-22T17:01:00Z', depositSnapshotAccount: 'snapshot', snapshotSealed: true });
    expect(isSettlementTabRow(row, 'pending', cycle)).toBe(false);
    expect(isSettlementTabRow(row, 'pending-all', cycle)).toBe(true);
    expect(settlementReadiness(row, cycle).label).toBe('Waiting');
  });

  it('preserves snapshot membership when using queue fallback data', () => {
    const [row] = settlementRowsFromOrders(
      [
        {
          id: 'SUB-1',
          investor: 'subscriber',
          amount: 125,
          status: 'Pending',
          risk: 'Low',
          proposalAccount: 'proposal',
          batchSnapshotId: 0,
          batchSnapshotAccount: 'snapshot',
          submittedAt: '2026-09-22T12:00:00Z',
        },
      ],
      'USDC'
    );
    expect(row.depositSnapshotAccount).toBe('snapshot');
    expect(isCleanBatchRow(row)).toBe(false);
    expect(isSettlementTabRow(row, 'pending-all', cycle)).toBe(true);
    expect(isSettlementTabRow(row, 'pending', cycle)).toBe(false);
  });

  it('requires redemption timestamps in the window and excludes cancelled requests', () => {
    expect(isSettlementTabRow(request({ type: 'Redeem', submittedAt: undefined }), 'pending', cycle)).toBe(false);
    expect(isSettlementTabRow(request({ type: 'Redeem', submittedAt: undefined }), 'pending-all', cycle)).toBe(true);
    expect(isSettlementTabRow(request({ proposalStatus: 'CANCELLED' }), 'pending-all', cycle)).toBe(false);
  });
});

describe('interval subscription cycles', () => {
  it.each([
    ['2026-09-22T17:14:59.999Z', '2026-09-22T16:45:00Z', '2026-09-22T17:00:00Z', '2026-09-22T17:15:00Z'],
    ['2026-09-22T17:15:00Z', '2026-09-22T17:00:00Z', '2026-09-22T17:15:00Z', '2026-09-22T17:30:00Z'],
    // Weekends and early closes have cutoffs like any other day.
    ['2026-09-26T03:07:00Z', '2026-09-26T02:45:00Z', '2026-09-26T03:00:00Z', '2026-09-26T03:15:00Z'],
    ['2026-11-27T16:20:00Z', '2026-11-27T16:00:00Z', '2026-11-27T16:15:00Z', '2026-11-27T16:30:00Z'],
  ])('at %s opens Pending at %s and closes it at %s, next at %s', (now, previous, last, next) => {
    expect(cycleAt(now, 15)).toEqual({
      previousCutoff: Date.parse(previous),
      lastCutoff: Date.parse(last),
      nextCutoff: Date.parse(next),
      intervalMinutes: 15,
    });
  });

  it('labels the cutoff time and never flags an early close', () => {
    const cycle = cycleAt('2026-11-27T16:20:00Z', 15);
    expect(settlementCutoffLabel(cycle.nextCutoff)).toBe('11:30 AM ET');
    expect(isEarlyCloseCutoff(cycle)).toBe(false);
    expect(settlementCutoffSchedule(15)).toBe('every 15 minutes');
  });

  it('reports a waiting request against the cutoff after its submission', () => {
    const cycle = cycleAt('2026-09-22T17:20:00Z', 15);
    expect(settlementReadiness(request({ submittedAt: '2026-09-22T17:16:00Z' }), cycle)).toEqual({
      label: 'Waiting',
      detail: expect.stringContaining('1:30 PM'),
    });
  });
});
