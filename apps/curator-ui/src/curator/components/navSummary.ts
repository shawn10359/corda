import type { CuratorVTokenDailyNav, CuratorVTokenPriceEvent } from '../../app/types';

/**
 * `source_event_type` of a price the Chainlink oracle pushed, named after the oracle wrapper's
 * `update_chainlink_stream_cache` instruction (the wrapper emits no event to name it after).
 */
export const ORACLE_SOURCE_EVENT_TYPE = 'UpdateChainlinkStreamCache';

const UTC_DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const UTC_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/**
 * A timestamp in UTC, labelled as such: the NAV day is a UTC day, and an operator in another
 * timezone otherwise cannot tell which day a price belongs to.
 */
export function formatUtcTimestamp(value?: string | null): string {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${UTC_DATE_TIME.format(date)} UTC`;
}

/** A NAV day (`YYYY-MM-DD`, a UTC day) for display. */
export function formatNavDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return UTC_DATE.format(date);
}

/** How long ago `value` was, coarsely: "3h 12m ago". */
export function formatAge(value: string | null | undefined, now: Date): string | undefined {
  if (!value) return undefined;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return undefined;
  const minutes = Math.max(0, Math.floor((now.getTime() - then) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function isOracleSource(sourceEventType?: string | null): boolean {
  return sourceEventType === ORACLE_SOURCE_EVENT_TYPE;
}

/** Where a price came from, in the operator's terms. */
export function sourceLabel(sourceEventType?: string | null): string {
  if (!sourceEventType) return 'Unknown';
  if (isOracleSource(sourceEventType)) return 'Chainlink oracle';
  return `Settlement (${sourceEventType})`;
}

export function percentChange(current: number, previous?: number): number | undefined {
  if (previous === undefined || !(previous > 0) || !Number.isFinite(current)) return undefined;
  return ((current - previous) / previous) * 100;
}

export function formatPercentChange(change?: number): string {
  if (change === undefined) return '—';
  return `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function eventTime(event: CuratorVTokenPriceEvent): number {
  const value = Date.parse(event.onChainTimestamp ?? event.indexerUpdatedAt ?? '');
  return Number.isFinite(value) ? value : 0;
}

export interface NavSummary {
  /** The latest day's official NAV, or `undefined` before the first price is indexed. */
  nav?: CuratorVTokenDailyNav;
  /** The official NAV of the day before [nav]'s. */
  previousNav?: CuratorVTokenDailyNav;
  /** [nav] against [previousNav], in percent. */
  navChange?: number;
  /**
   * Whether [nav] is today's (UTC) and so can still move: the day's NAV is its last oracle price,
   * so a later push today replaces it.
   */
  provisional: boolean;
  /** Whether no price has been indexed for today (UTC) yet. */
  awaitingToday: boolean;
  /** The most recent price the oracle pushed. */
  lastOraclePush?: CuratorVTokenPriceEvent;
  /** The most recent price of any kind, settlements included. */
  latestPrice?: CuratorVTokenPriceEvent;
  /**
   * Whether [latestPrice] is not the price [nav] is: a settlement executed at its own price after
   * the oracle's push, which the NAV deliberately ignores.
   */
  latestPriceDiffersFromNav: boolean;
}

/**
 * What the NAV screen shows, from the indexer's daily NAV (newest day first) and its recorded price
 * events (any order).
 */
export function summarizeNav(dailyNav: CuratorVTokenDailyNav[], priceEvents: CuratorVTokenPriceEvent[], now: Date): NavSummary {
  const days = dailyNav.filter((item) => item.price > 0);
  const nav = days[0];
  const previousNav = days[1];
  const prices = priceEvents.filter((event) => event.price > 0).sort((left, right) => eventTime(right) - eventTime(left));
  const latestPrice = prices[0];
  const today = utcDay(now);

  return {
    nav,
    previousNav,
    navChange: nav ? percentChange(nav.price, previousNav?.price) : undefined,
    provisional: nav?.date === today,
    awaitingToday: nav?.date !== today,
    lastOraclePush: prices.find((event) => isOracleSource(event.sourceEventType)),
    latestPrice,
    latestPriceDiffersFromNav: Boolean(nav && latestPrice && latestPrice.priceRaw !== nav.priceRaw),
  };
}
