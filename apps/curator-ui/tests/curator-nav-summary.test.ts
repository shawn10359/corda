import { describe, expect, it } from 'vitest';

import { ORACLE_SOURCE_EVENT_TYPE, formatAge, formatNavDate, formatUtcTimestamp, sourceLabel, summarizeNav } from '../src/curator/components/navSummary';
import type { CuratorVTokenDailyNav, CuratorVTokenPriceEvent } from '../src/app/types';

function day(date: string, price: number, overrides: Partial<CuratorVTokenDailyNav> = {}): CuratorVTokenDailyNav {
  return {
    date,
    priceRaw: String(Math.round(price * 1_000_000)),
    price,
    sourceEventType: ORACLE_SOURCE_EVENT_TYPE,
    timestamp: `${date}T08:45:00Z`,
    ...overrides,
  };
}

function priceEvent(id: string, price: number, onChainTimestamp: string, sourceEventType = ORACLE_SOURCE_EVENT_TYPE): CuratorVTokenPriceEvent {
  return {
    id,
    mint: 'Mint1111111111111111111111111111111111111111',
    priceRaw: String(Math.round(price * 1_000_000)),
    price,
    sourceEventType,
    signature: `sig-${id}`,
    slot: 1,
    onChainTimestamp,
    indexerUpdatedAt: null,
  };
}

const NOW = new Date('2026-10-06T14:00:00Z');

describe('UTC formatting', () => {
  it('labels timestamps as UTC whatever the runtime timezone', () => {
    expect(formatUtcTimestamp('2026-10-06T08:45:00Z')).toBe('6 Oct 2026, 08:45 UTC');
    expect(formatUtcTimestamp('2026-10-06T23:30:00-02:00')).toBe('7 Oct 2026, 01:30 UTC');
  });

  it('says so when there is no timestamp', () => {
    expect(formatUtcTimestamp(null)).toBe('Not recorded');
  });

  it('reads a NAV date as a UTC day, not shifted by the local offset', () => {
    expect(formatNavDate('2026-10-06')).toBe('6 Oct 2026');
  });

  it('gives a coarse age', () => {
    expect(formatAge('2026-10-06T13:59:30Z', NOW)).toBe('just now');
    expect(formatAge('2026-10-06T13:15:00Z', NOW)).toBe('45m ago');
    expect(formatAge('2026-10-06T08:45:00Z', NOW)).toBe('5h 15m ago');
    expect(formatAge('2026-10-01T14:00:00Z', NOW)).toBe('5d ago');
  });
});

describe('sourceLabel', () => {
  it('names the oracle and the settlement a price came from', () => {
    expect(sourceLabel(ORACLE_SOURCE_EVENT_TYPE)).toBe('Chainlink oracle');
    expect(sourceLabel('InvestmentSettled')).toBe('Settlement (InvestmentSettled)');
  });
});

describe('summarizeNav', () => {
  it("takes the newest day as the NAV and marks today's as provisional", () => {
    const summary = summarizeNav([day('2026-10-06', 1.022826), day('2026-10-05', 1.02)], [], NOW);

    expect(summary.nav?.date).toBe('2026-10-06');
    expect(summary.previousNav?.date).toBe('2026-10-05');
    expect(summary.navChange).toBeCloseTo(0.2771, 3);
    expect(summary.provisional).toBe(true);
    expect(summary.awaitingToday).toBe(false);
  });

  it("awaits today's NAV when the newest day is an earlier one", () => {
    const summary = summarizeNav([day('2026-10-05', 1.02)], [], NOW);

    expect(summary.provisional).toBe(false);
    expect(summary.awaitingToday).toBe(true);
  });

  it('finds the last oracle push among settlement prices, whatever their order', () => {
    const summary = summarizeNav(
      [day('2026-10-06', 1.022826)],
      [
        priceEvent('oracle-old', 1.02, '2026-10-05T08:45:00Z'),
        priceEvent('settlement', 1.0231, '2026-10-06T10:00:00Z', 'InvestmentSettled'),
        priceEvent('oracle-new', 1.022826, '2026-10-06T08:45:00Z'),
      ],
      NOW
    );

    expect(summary.lastOraclePush?.id).toBe('oracle-new');
    expect(summary.latestPrice?.id).toBe('settlement');
  });

  it('flags a later settlement price that is not the NAV', () => {
    const summary = summarizeNav(
      [day('2026-10-06', 1.022826)],
      [priceEvent('oracle', 1.022826, '2026-10-06T08:45:00Z'), priceEvent('settlement', 1.0231, '2026-10-06T10:00:00Z', 'InvestmentSettled')],
      NOW
    );

    expect(summary.latestPriceDiffersFromNav).toBe(true);
  });

  it('does not flag the latest price when it is the NAV', () => {
    const summary = summarizeNav([day('2026-10-06', 1.022826)], [priceEvent('oracle', 1.022826, '2026-10-06T08:45:00Z')], NOW);

    expect(summary.latestPriceDiffersFromNav).toBe(false);
  });

  it('has no NAV before any day is indexed', () => {
    const summary = summarizeNav([], [], NOW);

    expect(summary.nav).toBeUndefined();
    expect(summary.navChange).toBeUndefined();
    expect(summary.awaitingToday).toBe(true);
  });
});
