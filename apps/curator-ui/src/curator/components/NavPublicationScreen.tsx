import { Copy } from 'lucide-react';

import type { CuratorState, CuratorVTokenDailyNav, CuratorVTokenPriceEvent } from '../../app/types';
import { tokenLabels } from '../../app/tokenLabels';
import CuratorFooter from './CuratorFooter';
import {
  formatAge,
  formatNavDate,
  formatPercentChange,
  formatUtcTimestamp,
  isOracleSource,
  percentChange,
  sourceLabel,
  summarizeNav,
  type NavSummary,
} from './navSummary';

function formatPrice(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `$${safe.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 6,
  }).format(Number.isFinite(value) ? value : 0);
}

function shortAddress(value?: string | null): string {
  if (!value) return 'Not indexed';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function eventTimestamp(event?: CuratorVTokenPriceEvent): string {
  return formatUtcTimestamp(event?.onChainTimestamp ?? event?.indexerUpdatedAt);
}

function NavMetric({ label, value, chips = [], detail }: { label: string; value: string; chips?: Array<string | undefined>; detail?: string }) {
  const shown = chips.filter((chip): chip is string => Boolean(chip));
  return (
    <article className='min-h-[112px] rounded-[16px] border border-[#e4e4e4] bg-[#fbfbfb] p-6'>
      <span className='text-[14px] font-normal leading-5 text-[#888888]'>{label}</span>
      <strong className='mt-5 block text-[24px] font-medium leading-6 text-[#1b1a1a]'>{value}</strong>
      {shown.length ? (
        <span className='mt-3 flex flex-wrap gap-2'>
          {shown.map((chip) => (
            <span key={chip} className='inline-flex h-6 items-center rounded-[6px] bg-[#eeeeee] px-2 text-[11px] font-medium text-[#888888]'>
              {chip}
            </span>
          ))}
        </span>
      ) : null}
      {detail ? <p className='m-0 mt-3 text-[12px] leading-4 text-[#888888]'>{detail}</p> : null}
    </article>
  );
}

function StatusPill({ label }: { label: string }) {
  return (
    <span className='inline-flex h-7 items-center gap-2 rounded-full bg-emerald-100 px-3 text-[12px] font-medium leading-4 text-emerald-700'>
      <span className='size-2 rounded-full bg-emerald-500' />
      {label}
    </span>
  );
}

function AddressWithCopy({ value }: { value: string }) {
  return (
    <span className='inline-flex max-w-full items-center gap-2'>
      <span className='truncate font-mono'>{shortAddress(value)}</span>
      {value ? <Copy size={15} className='shrink-0 text-[#c4c4c4]' aria-hidden='true' /> : null}
    </span>
  );
}

function ReadStatusBanner({ curator }: { curator: CuratorState }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  if (curator.dailyNav?.loaded === false) {
    return (
      <section className='rounded-[12px] border border-red-200 bg-red-50 p-4'>
        <h2 className='m-0 text-[14px] font-semibold text-red-800'>Daily NAV indexer read failed</h2>
        <p className='m-0 mt-1 text-[13px] leading-5 text-red-700'>{curator.dailyNav.error ?? `${tokens.vtoken} daily NAV is unavailable.`}</p>
      </section>
    );
  }

  if (curator.priceEvents?.loaded === false) {
    return (
      <section className='rounded-[12px] border border-red-200 bg-red-50 p-4'>
        <h2 className='m-0 text-[14px] font-semibold text-red-800'>Price indexer read failed</h2>
        <p className='m-0 mt-1 text-[13px] leading-5 text-red-700'>{curator.priceEvents.error ?? `${tokens.vtoken} price history is unavailable.`}</p>
      </section>
    );
  }

  if (!curator.priceEvents?.items.length) {
    return (
      <section className='rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-4'>
        <h2 className='m-0 text-[14px] font-semibold text-[#1b1a1a]'>No indexed price events</h2>
        <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>The indexer returned no {tokens.vtoken} price events for the configured mint.</p>
      </section>
    );
  }

  return null;
}

function NavRuleNote() {
  return (
    <section className='rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-4'>
      <h2 className='m-0 text-[14px] font-semibold text-[#1b1a1a]'>How the daily NAV is set</h2>
      <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>
        Each UTC day's NAV is the last price the Chainlink oracle pushed that day (00:00–23:59 UTC); on a day the oracle did not price, it is the day's last
        settlement price. Holdings and returns are valued at it. Settlements execute at the oracle price at the moment they settle. All times on this page are
        UTC.
      </p>
    </section>
  );
}

function LatestPriceNotice({ summary }: { summary: NavSummary }) {
  const { latestPrice, nav } = summary;
  if (!summary.latestPriceDiffersFromNav || !latestPrice || !nav) return null;
  return (
    <section className='rounded-[12px] border border-amber-200 bg-amber-50 p-4'>
      <h2 className='m-0 text-[14px] font-semibold text-amber-900'>Latest recorded price is not the NAV</h2>
      <p className='m-0 mt-1 text-[13px] leading-5 text-amber-800'>
        {formatPrice(latestPrice.price)} from {sourceLabel(latestPrice.sourceEventType).toLowerCase()} at {eventTimestamp(latestPrice)}. The NAV for{' '}
        {formatNavDate(nav.date)} stays {formatPrice(nav.price)}
        {isOracleSource(nav.sourceEventType) ? ', the oracle price for the day' : ''}.
      </p>
    </section>
  );
}

function nextUpdateDetail(summary: NavSummary): string {
  const schedule = 'The oracle publishes when the Chainlink NAV feed changes; there is no fixed schedule.';
  if (summary.awaitingToday) return `${schedule} No price is indexed for today (UTC) yet.`;
  return `${schedule} Today's NAV can still change until 00:00 UTC.`;
}

function DailyNavTable({ days }: { days: CuratorVTokenDailyNav[] }) {
  const shown = days.slice(0, 30);
  return (
    <section className='grid gap-4'>
      <h2 className='m-0 text-[20px] font-medium leading-6 text-[#1b1a1a]'>Daily NAV History</h2>
      <div className='overflow-hidden rounded-[10px] bg-[#fbfbfb]'>
        <div className='overflow-x-auto'>
          <table className='min-w-[880px] w-full border-collapse text-left'>
            <thead className='bg-[#1b1a1a] text-[#fbfbfb]'>
              <tr>
                {['NAV date (UTC)', 'NAV', 'Change', 'Source', 'Last price recorded (UTC)'].map((header) => (
                  <th key={header} className='h-10 px-6 text-[12px] font-normal leading-4'>
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((day, index) => (
                <tr key={day.date} className='border-b border-[#eeeeee] text-[12px] font-normal leading-4 text-[#555555]'>
                  <td className='h-[52px] px-6'>{formatNavDate(day.date)}</td>
                  <td className='h-[52px] px-6'>{formatPrice(day.price)}</td>
                  <td className='h-[52px] px-6'>{formatPercentChange(percentChange(day.price, days[index + 1]?.price))}</td>
                  <td className='h-[52px] px-6'>{sourceLabel(day.sourceEventType)}</td>
                  <td className='h-[52px] px-6'>{formatUtcTimestamp(day.timestamp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className='flex min-h-16 flex-wrap items-center justify-between gap-4 border-t border-[#eeeeee] px-6 py-4'>
          <p className='m-0 text-[14px] leading-4 text-[#9e9e9e]'>
            <strong className='font-medium text-[#1b1a1a]'>{shown.length}</strong> of {days.length} NAV day{days.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>
    </section>
  );
}

function PricePublicationStatus() {
  return (
    <section className='grid min-h-[64px] gap-4 rounded-[12px] bg-[#272626] p-4 text-white md:grid-cols-[minmax(0,1fr)_auto] md:items-center'>
      <div className='min-w-0'>
        <h2 className='m-0 text-[14px] font-medium leading-4 text-[#fbfbfb]'>Oracle price publishing</h2>
        <p className='m-0 mt-1 text-[12px] font-normal leading-4 text-[#c4c4c4]'>
          Read-only in this UI until the curator backend exposes an oracle update transaction route.
        </p>
      </div>
      <span className='inline-flex h-8 items-center rounded-[6px] bg-[#404040] px-3 text-[12px] font-semibold text-[#fbfbfb]'>Read-only</span>
    </section>
  );
}

function ChangeHistoryTable({ events, vtokenLabel }: { events: CuratorVTokenPriceEvent[]; vtokenLabel: string }) {
  return (
    <section className='grid gap-4'>
      <h2 className='m-0 text-[20px] font-medium leading-6 text-[#1b1a1a]'>Recorded Price Events</h2>
      <div className='overflow-hidden rounded-[10px] bg-[#fbfbfb]'>
        <div className='overflow-x-auto'>
          <table className='min-w-[1040px] w-full border-collapse text-left'>
            <thead className='bg-[#1b1a1a] text-[#fbfbfb]'>
              <tr>
                {[`${vtokenLabel} price`, 'Change', 'Source', 'Status', 'Price time (UTC)', 'Signature'].map((header) => (
                  <th key={header} className='h-10 px-6 text-[12px] font-normal leading-4'>
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.map((event, index) => (
                <tr key={event.id || `${event.signature}-${index}`} className='border-b border-[#eeeeee] text-[12px] font-normal leading-4 text-[#555555]'>
                  <td className='h-[52px] px-6'>{formatPrice(event.price)}</td>
                  <td className='h-[52px] px-6'>{formatPercentChange(percentChange(event.price, events[index + 1]?.price))}</td>
                  <td className='h-[52px] px-6'>{sourceLabel(event.sourceEventType)}</td>
                  <td className='h-[52px] px-6'>
                    <StatusPill label='Indexed' />
                  </td>
                  <td className='h-[52px] px-6'>{eventTimestamp(event)}</td>
                  <td className='h-[52px] px-6'>
                    <AddressWithCopy value={event.signature} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className='flex min-h-16 flex-wrap items-center justify-between gap-4 border-t border-[#eeeeee] px-6 py-4'>
          <p className='m-0 text-[14px] leading-4 text-[#9e9e9e]'>
            <strong className='font-medium text-[#1b1a1a]'>{events.length}</strong> indexed event{events.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>
    </section>
  );
}

export default function NavPublicationScreen({ curator }: { curator: CuratorState; isSubmitting: boolean }) {
  const now = new Date();
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const events = curator.priceEvents?.items ?? [];
  const days = curator.dailyNav?.items ?? [];
  const summary = summarizeNav(days, events, now);
  const { nav, previousNav, lastOraclePush } = summary;
  const navPrice = nav?.price ?? summary.latestPrice?.price ?? (Number(curator.navDraft) || 0);
  const totalSupply = curator.vtokenSupply?.totalBalance ?? 0;
  const aum = totalSupply * navPrice;

  return (
    <section className='grid gap-10'>
      <div className='grid gap-6'>
        <div className='grid gap-4 lg:grid-cols-3'>
          <NavMetric
            label={nav ? `Daily NAV · ${formatNavDate(nav.date)} (UTC)` : 'Daily NAV'}
            value={nav ? formatPrice(nav.price) : 'Not indexed'}
            chips={nav ? [sourceLabel(nav.sourceEventType), summary.provisional ? 'Provisional until 00:00 UTC' : 'Final'] : ['No NAV day indexed']}
            detail={nav ? `Last price recorded ${formatUtcTimestamp(nav.timestamp)}` : undefined}
          />
          <NavMetric
            label='Last oracle push'
            value={lastOraclePush ? eventTimestamp(lastOraclePush) : 'None indexed'}
            chips={
              lastOraclePush ? [formatAge(lastOraclePush.onChainTimestamp ?? lastOraclePush.indexerUpdatedAt, now), formatPrice(lastOraclePush.price)] : []
            }
            detail={
              lastOraclePush ? `Chainlink observation time · ${shortAddress(lastOraclePush.signature)}` : 'No Chainlink price has been indexed for this mint.'
            }
          />
          <NavMetric
            label='Next NAV update'
            value={summary.awaitingToday ? 'Awaiting today\u2019s NAV' : 'On next oracle push'}
            chips={[`Now ${formatUtcTimestamp(now.toISOString())}`]}
            detail={nextUpdateDetail(summary)}
          />
        </div>

        <div className='grid gap-4 lg:grid-cols-3'>
          <NavMetric
            label={previousNav ? `Previous NAV · ${formatNavDate(previousNav.date)} (UTC)` : 'Previous NAV'}
            value={previousNav ? formatPrice(previousNav.price) : 'Unavailable'}
            chips={previousNav ? [`Change ${formatPercentChange(summary.navChange)}`, sourceLabel(previousNav.sourceEventType)] : []}
          />
          <NavMetric label='Total Supply' value={formatNumber(totalSupply)} chips={[`${curator.vtokenSupply?.ownersCount ?? 0} owners`]} />
          <NavMetric
            label='Indexed AUM'
            value={formatUsd(aum)}
            chips={[curator.vtokenSupply?.loaded ? (nav ? 'Supply x daily NAV' : 'Supply x latest price') : 'Supply unavailable']}
          />
        </div>

        <ReadStatusBanner curator={curator} />
        <LatestPriceNotice summary={summary} />
        <NavRuleNote />
        <PricePublicationStatus />
        <DailyNavTable days={days} />
        <ChangeHistoryTable events={events} vtokenLabel={tokens.vtoken} />
      </div>

      <CuratorFooter />
    </section>
  );
}
