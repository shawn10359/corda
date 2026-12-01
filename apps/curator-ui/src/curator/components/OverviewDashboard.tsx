import { useMemo, useState } from 'react';
import { ArrowRight, Check, Copy, RefreshCw } from 'lucide-react';
import { Link, useRevalidator } from 'react-router';

import type { CuratorIndexerReadStatus, CuratorProposalState, CuratorState, CuratorVTokenPriceEvent, Fund, QueueOrder } from '../../app/types';
import { getCuratorNetwork } from '../../chain/contracts/runtime';
import { tokenLabels } from '../../app/tokenLabels';
import { isCuratorDemoMode, readDemoOfframpHandoffs } from '../../app/productData';
import SolanaAddressLink from './SolanaAddressLink';
import { formatNavDate } from './navSummary';

interface OverviewDashboardProps {
  curator: CuratorState;
  fund: Fund;
}

interface ChartPoint {
  event: CuratorVTokenPriceEvent;
  label: string;
  price: number;
  value: number;
  x: number;
  y: number;
}

const chartBox = { left: 12, right: 728, top: 18, bottom: 230, fillBottom: 252 };
const OFFRAMP_STEPS = [
  { key: 'providerReference', label: 'OpenPayd' },
  { key: 'cashReceiptReference', label: 'SPC cash' },
  { key: 'settlementReference', label: 'JPM loan-note trade' },
  { key: 'navPrice', label: 'NAV' },
] as const;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatUsd(value: number, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits,
  }).format(Number.isFinite(value) ? value : 0);
}

function formatCompactUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    compactDisplay: 'short',
    currency: 'USD',
    maximumFractionDigits: 2,
    notation: 'compact',
    style: 'currency',
  }).format(Number.isFinite(value) ? value : 0);
}

function formatNumber(value: number, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits,
  }).format(Number.isFinite(value) ? value : 0);
}

function formatPrice(value?: number | null): string {
  if (!value || !Number.isFinite(value)) return 'Unavailable';
  return `$${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
}

function formatDate(value?: string | null): string {
  if (!value) return 'No indexed timestamp';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function shortAddress(value?: string | null): string {
  if (!value) return 'Unavailable';
  return value.length > 20 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function eventTime(event: CuratorVTokenPriceEvent): string | null {
  return event.onChainTimestamp ?? event.indexerUpdatedAt;
}

function eventSortValue(event: CuratorVTokenPriceEvent, fallbackIndex: number): number {
  const parsed = Date.parse(eventTime(event) ?? '');
  return Number.isNaN(parsed) ? fallbackIndex : parsed;
}

function chartLabel(event: CuratorVTokenPriceEvent, index: number): string {
  const timestamp = eventTime(event);
  if (!timestamp) return `#${index + 1}`;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return `#${index + 1}`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: '2-digit' }).format(date);
}

function buildSmoothPath(points: Array<{ x: number; y: number }>) {
  if (!points.length) return '';
  const [first, ...rest] = points;

  return rest.reduce((path, point, index) => {
    const previous = points[index];
    const midX = (previous.x + point.x) / 2;
    return `${path} C ${midX} ${previous.y}, ${midX} ${point.y}, ${point.x} ${point.y}`;
  }, `M ${first.x} ${first.y}`);
}

async function copyText(value: string) {
  if (!value) return;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    await copyText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  return (
    <span className='inline-flex h-8 max-w-full items-center gap-1 rounded-[7px] bg-white/8 px-2 font-mono text-[12px] text-[#d7d7d7] transition hover:bg-white/12'>
      <SolanaAddressLink address={value} className='min-w-0 px-1 text-[#d7d7d7]' title={`Open ${label} in Solana Explorer`}>
        {shortAddress(value)}
      </SolanaAddressLink>
      <button
        type='button'
        onClick={handleCopy}
        className='grid size-6 shrink-0 place-items-center rounded-[5px] text-[#a8a8a8] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/35'
        aria-label={`Copy ${label}`}
        title={`Copy ${label}`}
      >
        {copied ? <Check size={14} className='text-emerald-400' aria-hidden='true' /> : <Copy size={14} className='text-[#a8a8a8]' aria-hidden='true' />}
        <span className='sr-only' aria-live='polite'>
          {copied ? `${label} copied` : ''}
        </span>
      </button>
    </span>
  );
}

function statusTone(value?: string) {
  const normalized = (value ?? '').toLowerCase();
  if (normalized.includes('emergency') || normalized.includes('failed') || normalized.includes('not-found')) return 'red';
  if (normalized.includes('paused') || normalized.includes('offline') || normalized.includes('unavailable') || normalized.includes('no deployed vault'))
    return 'amber';
  return 'green';
}

function StatusBadge({ label, tone = 'green' }: { label: string; tone?: 'green' | 'amber' | 'red' }) {
  const classes = tone === 'red' ? 'bg-red-100 text-red-700' : tone === 'amber' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700';
  const dot = tone === 'red' ? 'bg-red-500' : tone === 'amber' ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <span className={`inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 text-[12px] font-semibold ${classes}`}>
      <span className={`size-2 rounded-full ${dot}`} aria-hidden='true' />
      {label}
    </span>
  );
}

function ChartMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className='inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-[#dce8f1] bg-[#f7fbfe] px-3 py-1.5 text-[12px]'>
      <span className='size-2 rounded-full bg-[#4ca7e8]' aria-hidden='true' />
      <span className='text-[#70808d]'>{label}</span>
      <strong className='font-semibold text-[#1b1a1a]'>{value}</strong>
    </div>
  );
}

function TvlHistoryChart({
  events,
  supplyError,
  supplyLoaded,
  totalSupply,
  vtokenLabel,
}: {
  events: CuratorVTokenPriceEvent[];
  supplyError?: string;
  supplyLoaded: boolean;
  totalSupply: number;
  vtokenLabel: string;
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const series = useMemo(() => {
    return [...events]
      .filter((event) => Number.isFinite(event.price) && event.price > 0)
      .sort((left, right) => eventSortValue(left, 0) - eventSortValue(right, 1))
      .slice(-16);
  }, [events]);

  const points = useMemo<ChartPoint[]>(() => {
    if (!supplyLoaded || !series.length) return [];
    const values = series.map((event) => event.price * totalSupply);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = max === min ? Math.max(Math.abs(max) * 0.08, 1) : Math.max((max - min) * 0.18, max * 0.002, 1);
    const low = Math.max(0, min - pad);
    const high = max + pad;
    const span = chartBox.right - chartBox.left;
    const height = chartBox.bottom - chartBox.top;

    return series.map((event, index) => {
      const denominator = high - low || 1;
      const value = event.price * totalSupply;
      const normalized = (value - low) / denominator;
      const x = series.length === 1 ? chartBox.left + span / 2 : chartBox.left + (span * index) / (series.length - 1);
      const y = chartBox.bottom - clamp(normalized, 0, 1) * height;

      return {
        event,
        label: chartLabel(event, index),
        price: event.price,
        value,
        x,
        y,
      };
    });
  }, [series, supplyLoaded, totalSupply]);

  if (!points.length) {
    return (
      <section className='rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-5'>
        <h2 className='m-0 text-[20px] font-semibold text-[#111111]'>Indexed TVL History</h2>
        <div className='mt-4 rounded-[10px] border border-dashed border-[#cfcfcf] bg-white p-8 text-center'>
          <p className='m-0 text-[14px] font-semibold text-[#555555]'>
            {supplyLoaded ? `No ${vtokenLabel} price events returned by the indexer.` : `${vtokenLabel} supply is unavailable.`}
          </p>
          <p className='m-0 mt-2 text-[13px] leading-5 text-[#888888]'>
            {supplyLoaded
              ? 'TVL will populate after indexed price events are available for the configured mint.'
              : (supplyError ?? 'TVL requires a successful total-supply read and indexed price events.')}
          </p>
        </div>
      </section>
    );
  }

  const activeIndex = hoverIndex ?? points.length - 1;
  const activePoint = points[activeIndex] ?? points[points.length - 1];
  const path = buildSmoothPath(points);
  const areaPath = `${path} L ${points[points.length - 1].x} ${chartBox.fillBottom} L ${points[0].x} ${chartBox.fillBottom} Z`;
  const minTvl = Math.min(...points.map((point) => point.value));
  const maxTvl = Math.max(...points.map((point) => point.value));
  const tooltipXTransform = activePoint.x < 170 ? '18px' : activePoint.x > 570 ? '-112%' : '-50%';
  const tooltipYTransform = activePoint.y > 86 ? '-112%' : '18px';

  function updateActivePoint(clientX: number, target: EventTarget & HTMLDivElement) {
    const rect = target.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    const svgX = ratio * 740;
    const nearest = points.reduce((bestIndex, point, index) => (Math.abs(point.x - svgX) < Math.abs(points[bestIndex].x - svgX) ? index : bestIndex), 0);
    setHoverIndex(nearest);
  }

  return (
    <section className='overflow-hidden rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-5'>
      <div className='mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
        <div>
          <h2 className='m-0 text-[20px] font-semibold text-[#111111]'>Indexed TVL History</h2>
          <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>Derived from indexed {vtokenLabel} prices and the current indexed supply.</p>
        </div>
        <div className='flex max-w-full items-center gap-2 overflow-x-auto pb-0.5'>
          <ChartMetric label='Price history' value={`${points.length} events`} />
          <ChartMetric label='TVL range' value={`${formatCompactUsd(minTvl)} – ${formatCompactUsd(maxTvl)}`} />
        </div>
      </div>

      <div
        role='application'
        tabIndex={0}
        aria-label='Interactive indexed TVL chart'
        className='relative h-[300px] overflow-hidden rounded-[10px] bg-white outline-none focus-visible:ring-2 focus-visible:ring-[#66aee2]/40'
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            setHoverIndex((index) => Math.max(0, (index ?? points.length - 1) - 1));
          }
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            setHoverIndex((index) => Math.min(points.length - 1, (index ?? points.length - 1) + 1));
          }
        }}
      >
        <div className='grid h-full grid-cols-[56px_minmax(0,1fr)]'>
          <div className='relative min-w-0' aria-hidden='true'>
            <div className='absolute inset-x-0 top-5 grid h-[212px] content-between pr-3 text-right text-[11px] text-[#999999]'>
              <span>{formatCompactUsd(maxTvl)}</span>
              <span>{formatCompactUsd((maxTvl + minTvl) / 2)}</span>
              <span>{formatCompactUsd(minTvl)}</span>
            </div>
          </div>

          <div
            className='relative min-w-0'
            onPointerMove={(event) => updateActivePoint(event.clientX, event.currentTarget)}
            onPointerLeave={() => setHoverIndex(null)}
          >
            <svg className='absolute inset-0 h-full w-full' viewBox='0 0 740 270' preserveAspectRatio='none' aria-hidden='true'>
              <defs>
                <linearGradient id='overviewLiveTvlArea' x1='0' x2='0' y1='0' y2='1'>
                  <stop offset='0%' stopColor='#82bde3' stopOpacity='0.58' />
                  <stop offset='100%' stopColor='#82bde3' stopOpacity='0.04' />
                </linearGradient>
              </defs>
              {[60, 110, 160, 210].map((y) => (
                <line key={y} x1={chartBox.left} x2={chartBox.right} y1={y} y2={y} stroke='#eeeeee' />
              ))}
              {hoverIndex !== null ? <line x1={activePoint.x} x2={activePoint.x} y1='18' y2='230' stroke='#d5d5d5' strokeDasharray='3 4' /> : null}
              <path d={areaPath} fill='url(#overviewLiveTvlArea)' />
              <path d={path} fill='none' stroke='#4ca7e8' strokeWidth='2.5' vectorEffect='non-scaling-stroke' />
              <circle cx={activePoint.x} cy={activePoint.y} r='5' fill='#fbfbfb' stroke='#4ca7e8' strokeWidth='2' vectorEffect='non-scaling-stroke' />
            </svg>

            <div className='absolute bottom-3 left-[12px] right-[12px] flex justify-between text-[11px] text-[#999999]'>
              {points.map((point, index) => (
                <span
                  key={`${point.event.id}-${index}`}
                  className={index % Math.ceil(points.length / 6) === 0 || index === points.length - 1 ? 'block' : 'hidden md:block'}
                >
                  {point.label}
                </span>
              ))}
            </div>
            {hoverIndex !== null ? (
              <div
                className='pointer-events-none absolute rounded-[7px] bg-[#171717] px-3 py-2 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'
                style={{
                  left: `${(activePoint.x / 740) * 100}%`,
                  top: `${(activePoint.y / 270) * 100}%`,
                  transform: `translateX(${tooltipXTransform}) translateY(${tooltipYTransform})`,
                }}
              >
                <span className='block whitespace-nowrap text-[10px] uppercase tracking-[0.06em] text-[#9e9e9e]'>
                  TVL · {formatDate(eventTime(activePoint.event))}
                </span>
                <strong className='mt-0.5 block whitespace-nowrap text-[15px] leading-tight'>{formatUsd(activePoint.value, 2)}</strong>
                <div className='mt-2 grid gap-0.5 border-t border-white/15 pt-1.5 text-[10px] text-[#bdbdbd]'>
                  <span className='whitespace-nowrap'>Price {formatPrice(activePoint.price)}</span>
                  <span className='whitespace-nowrap'>
                    Supply {formatNumber(totalSupply, 4)} {vtokenLabel}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function rawAmountIsZero(value?: string | null) {
  if (!value) return true;
  try {
    return BigInt(value) === 0n;
  } catch {
    return false;
  }
}

function isBatchableOrder(order: QueueOrder) {
  const status = (order.statusRaw ?? order.status)
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  const isPending = status === 'PENDING' || order.status === 'Ready to Batch';
  const nettedAmount = order.proposalType === 'REDEMPTION' ? order.matchedUsdcRaw : order.nettedUsdcRaw;
  return isPending && rawAmountIsZero(nettedAmount);
}

function atomicUiAmount(value?: string | null) {
  if (!value) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

function isOfframpedProposal(proposal: CuratorProposalState) {
  const status = proposal.status
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return status === 'OFFRAMPED' || status === 'OFF_RAMPED';
}

function remainingOfframpUiAmount(proposal: CuratorProposalState) {
  const status = proposal.status
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if (proposal.proposalType !== 'DEPOSIT' || status !== 'PENDING') return 0;
  const depositAmount = atomicUiAmount(proposal.depositUsdcAmountRaw);
  const nettedAmount = atomicUiAmount(proposal.nettedUsdcRaw);
  return Math.max(depositAmount - nettedAmount, 0);
}

function offrampedUiAmount(proposal: CuratorProposalState) {
  const recordedAmount = atomicUiAmount(proposal.offrampedUsdcRaw);
  if (recordedAmount > 0) return recordedAmount;
  return remainingOfframpUiAmount(proposal);
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className='rounded-[10px] border border-[#e7e7e7] bg-[#fbfbfb] px-4 py-3'>
      <span className='block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#888888]'>{label}</span>
      <strong className='mt-2 block text-[20px] font-semibold leading-none text-[#111111]'>{value}</strong>
    </div>
  );
}

function PendingSettlementCard({
  subscriptions,
  redemptions,
  loaded,
  stablecoinLabel,
}: {
  subscriptions: QueueOrder[];
  redemptions: QueueOrder[];
  loaded: boolean;
  stablecoinLabel: string;
}) {
  const subscriptionValue = subscriptions.reduce((sum, order) => sum + order.amount, 0);
  const redemptionValue = redemptions.reduce((sum, order) => sum + order.amount, 0);
  const pendingValue = subscriptionValue + redemptionValue;
  const totalRequests = subscriptions.length + redemptions.length;

  return (
    <section className='grid gap-5 rounded-[14px] border border-[#dddddd] bg-white p-5 sm:p-6'>
      <div className='flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h2 className='m-0 mt-2 text-[22px] font-semibold leading-6 text-[#111111]'>Pending settlement</h2>
        </div>
        <StatusBadge
          label={!loaded ? 'Unavailable' : totalRequests > 0 ? `${totalRequests} ready to batch` : 'No pending requests'}
          tone={!loaded ? 'amber' : 'green'}
        />
      </div>

      {loaded && totalRequests > 0 ? (
        <>
          <div className='rounded-[12px] bg-[#f8f8f8] p-4 sm:p-5'>
            <div>
              <span className='block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#888888]'>Total pending</span>
              <strong className='mt-2 block text-[34px] font-semibold leading-none tracking-[-0.035em] text-[#111111] sm:text-[38px]'>
                {formatUsd(pendingValue, 2)} {stablecoinLabel}
              </strong>
            </div>
          </div>

          <div className='grid gap-3 sm:grid-cols-3'>
            <SummaryStat label='Subscriptions' value={formatNumber(subscriptions.length, 0)} />
            <SummaryStat label='Redemptions' value={formatNumber(redemptions.length, 0)} />
            <SummaryStat label='Total requests' value={formatNumber(totalRequests, 0)} />
          </div>
        </>
      ) : (
        <div className='rounded-[12px] border border-dashed border-[#cfcfcf] bg-[#fafafa] p-4'>
          <p className='m-0 text-[13px] font-semibold text-[#555555]'>
            {loaded ? 'No requests are waiting to be batched.' : 'Pending requests are unavailable.'}
          </p>
          {!loaded ? <p className='m-0 mt-2 text-[12px] leading-5 text-[#666666]'>Refresh to retry.</p> : null}
        </div>
      )}

      <div className='flex flex-col gap-4 border-t border-[#eeeeee] pt-4 sm:flex-row sm:items-center sm:justify-between'>
        <Link
          to='/curator/settlements'
          className='inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-[8px] bg-[#ff5637] px-4 text-[13px] font-semibold text-white transition hover:bg-[#ed3d2d] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#ff5637]/35'
        >
          Open settlement
          <ArrowRight size={15} aria-hidden='true' />
        </Link>
      </div>
    </section>
  );
}

function PendingOfframpCard({ proposals, loaded, stablecoinLabel }: { proposals: CuratorProposalState[]; loaded: boolean; stablecoinLabel: string }) {
  const demoMode = isCuratorDemoMode() || getCuratorNetwork() === 'localnet';
  const handoffs = demoMode ? readDemoOfframpHandoffs() : {};
  const ready = proposals
    .map((proposal) => ({ proposal, amount: remainingOfframpUiAmount(proposal) }))
    .filter(({ amount }) => amount > 0)
    .sort((left, right) => right.amount - left.amount || left.proposal.proposalId - right.proposal.proposalId);
  const readyTotal = ready.reduce((sum, candidate) => sum + candidate.amount, 0);
  const handoffPending = proposals.filter(
    (proposal) => isOfframpedProposal(proposal) && proposal.proposalType === 'DEPOSIT' && (!demoMode || Boolean(handoffs[proposal.proposalAccount]))
  );
  const handoffTotal = handoffPending.reduce((sum, proposal) => sum + offrampedUiAmount(proposal), 0);
  const totalSteps = handoffPending.length * OFFRAMP_STEPS.length;
  const completedSteps = handoffPending.reduce((sum, proposal) => {
    const handoff = handoffs[proposal.proposalAccount];
    return sum + OFFRAMP_STEPS.filter(({ key }) => Boolean(handoff?.[key]?.trim())).length;
  }, 0);
  const hasWork = ready.length > 0 || handoffPending.length > 0;

  return (
    <section className='self-start grid gap-4 overflow-hidden rounded-[16px] border border-[#e4e4e4] bg-white p-5 sm:p-6'>
      <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
        <div className='min-w-0'>
          <h2 className='m-0 mt-1.5 text-[22px] font-semibold leading-6 tracking-[-0.02em] text-[#111111]'>Off-ramp</h2>
        </div>
        {demoMode ? (
          <span className='inline-flex h-8 shrink-0 items-center rounded-full bg-[#eeeeee] px-3 text-[11px] font-semibold text-[#666666]'>Demo</span>
        ) : null}
      </div>

      {!loaded ? (
        <div className='rounded-[12px] border border-dashed border-[#cfcfcf] bg-[#fafafa] p-4 text-[13px] leading-5 text-[#666666]'>
          Off-ramp records are unavailable. Refresh the overview to retry, or check Data Health below.
        </div>
      ) : hasWork ? (
        <div className='overflow-hidden rounded-[12px] border border-[#eadfbd] bg-white divide-y divide-[#f1ead7]'>
          {ready.length ? (
            <div className='flex flex-col gap-3 bg-[#fafafa] p-4 sm:flex-row sm:items-center sm:justify-between'>
              <div className='min-w-0'>
                <span className='block text-[10px] font-bold uppercase tracking-[0.1em] text-[#666666]'>Ready to transfer</span>
                <div className='mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1'>
                  <strong className='text-[25px] font-semibold leading-none tracking-[-0.03em] text-[#111111]'>
                    {formatUsd(readyTotal, 2)} {stablecoinLabel}
                  </strong>
                  <span className='text-[12px] text-[#666666]'>
                    · {ready.length} subscription{ready.length === 1 ? '' : 's'}
                  </span>
                </div>
              </div>
              <Link
                to='/curator/management#offramp-kickoff'
                className='inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-[8px] border border-[#171717] bg-white px-3 text-[12px] font-semibold text-[#171717] transition hover:bg-[#171717] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#66aee2]/40'
              >
                Review off-ramp
                <ArrowRight size={14} aria-hidden='true' />
              </Link>
            </div>
          ) : null}

          {handoffPending.length ? (
            <div className='flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between'>
              <div className='min-w-0'>
                <span className='block text-[10px] font-bold uppercase tracking-[0.1em] text-[#666666]'>Handoff in progress</span>
                <div className='mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1'>
                  <strong className='text-[25px] font-semibold leading-none tracking-[-0.03em] text-[#111111]'>
                    {formatUsd(handoffTotal, 2)} {stablecoinLabel}
                  </strong>
                  <span className='text-[12px] text-[#725000]'>
                    · {handoffPending.length} subscription{handoffPending.length === 1 ? '' : 's'}
                  </span>
                </div>
                <span className='mt-1.5 block text-[11px] text-[#666666]'>
                  {demoMode ? `${completedSteps} of ${totalSteps} confirmations` : 'External records unavailable'}
                </span>
              </div>
              <Link
                to='/curator/settlements'
                className='inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-[8px] bg-[#171717] px-3 text-[12px] font-semibold text-white transition hover:bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-[#66aee2]/40'
              >
                Continue settlement
                <ArrowRight size={15} aria-hidden='true' />
              </Link>
            </div>
          ) : null}
        </div>
      ) : (
        <div className='grid gap-3 rounded-[12px] border border-dashed border-[#cfcfcf] bg-[#fafafa] p-4'>
          <p className='m-0 text-[13px] font-semibold text-[#555555]'>No subscriptions are ready to off-ramp.</p>
          <Link to='/curator/management' className='inline-flex w-fit items-center gap-2 text-[12px] font-semibold text-[#333333] hover:text-[#ff5637]'>
            Open treasury management
            <ArrowRight size={14} aria-hidden='true' />
          </Link>
        </div>
      )}
    </section>
  );
}

function OperationsOverview({ curator }: { curator: CuratorState }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const pendingSubscriptions = curator.queues.subscriptions.filter(isBatchableOrder);
  const pendingRedemptions = curator.queues.redemptions.filter(isBatchableOrder);
  const offRampProposals = curator.proposals?.items ?? [];

  return (
    <section className='grid gap-4'>
      <div className='px-1'>
        <h2 className='m-0 text-[20px] font-semibold text-[#111111]'>Operations</h2>
      </div>
      <div className='grid items-start gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(340px,0.65fr)]'>
        <PendingSettlementCard
          subscriptions={pendingSubscriptions}
          redemptions={pendingRedemptions}
          loaded={Boolean(curator.proposals?.loaded)}
          stablecoinLabel={tokens.stablecoin}
        />
        <PendingOfframpCard proposals={offRampProposals} loaded={Boolean(curator.proposals?.loaded)} stablecoinLabel={tokens.stablecoin} />
      </div>
    </section>
  );
}

function ReadHealthRow({ label, status }: { label: string; status?: CuratorIndexerReadStatus | { loaded: boolean; error?: string } }) {
  const loaded = Boolean(status?.loaded);
  const error = status?.error;
  const tone = error ? 'red' : loaded ? 'green' : 'amber';
  const text = error ? 'Failed' : loaded ? 'Loaded' : 'Unavailable';

  return (
    <div className='grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-[#eeeeee] py-3 last:border-b-0'>
      <span className='min-w-0 truncate text-[13px] font-semibold text-[#111111]'>{label}</span>
      <StatusBadge label={text} tone={tone} />
      {error ? <p className='col-span-2 m-0 text-[12px] leading-4 text-red-700'>{error}</p> : null}
    </div>
  );
}

function ReadHealthPanel({ curator }: { curator: CuratorState }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const contractLoaded = curator.contract.vaultConfig?.exists && curator.contract.vaultConfig.source === 'program';

  return (
    <section className='rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-5'>
      <h2 className='m-0 text-[20px] font-semibold text-[#111111]'>Data Health</h2>
      <div className='mt-4 grid gap-x-8 lg:grid-cols-2'>
        <ReadHealthRow
          label='Vault account'
          status={{ loaded: Boolean(contractLoaded), error: contractLoaded ? undefined : curator.contract.vaultAccountStatus }}
        />
        <ReadHealthRow label='Proposal feed' status={curator.proposals} />
        <ReadHealthRow label='Investor summary' status={curator.investorsRead} />
        <ReadHealthRow label={`${tokens.vtoken} prices`} status={curator.priceEvents} />
        <ReadHealthRow label={`${tokens.vtoken} supply`} status={curator.vtokenSupply} />
        <ReadHealthRow label='Holder balances' status={curator.vtokenBalances} />
        <ReadHealthRow label='Emergency events' status={curator.emergencyEvents} />
      </div>
    </section>
  );
}

function InvestorConcentration({ curator }: { curator: CuratorState }) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const demoMode = isCuratorDemoMode();
  const totalSupply = curator.vtokenSupply?.totalBalance ?? 0;
  const rankedBalances = (curator.vtokenBalances?.items ?? [])
    .filter((item) => Number.isFinite(item.balance) && item.balance > 0)
    .sort((left, right) => right.balance - left.balance || left.owner.localeCompare(right.owner));
  const balances = rankedBalances.slice(0, 5);
  const covered = balances.reduce((sum, item) => sum + item.balance, 0);
  const remainder = totalSupply > covered ? totalSupply - covered : 0;
  const shareDenominator = totalSupply > 0 ? Math.max(totalSupply, covered) : covered;
  const snapshotDrift = totalSupply > 0 && covered > totalSupply ? covered - totalSupply : 0;
  const rows = [
    ...balances.map((balance) => ({
      id: balance.owner,
      label: shortAddress(balance.owner),
      value: balance.balance,
      pct: shareDenominator > 0 ? (balance.balance / shareDenominator) * 100 : 0,
    })),
    ...(remainder > 0
      ? [
          {
            id: 'other',
            label: 'Other holders',
            value: remainder,
            pct: shareDenominator > 0 ? (remainder / shareDenominator) * 100 : 0,
          },
        ]
      : []),
  ];
  const colors = ['#ff5637', '#4ca7e8', '#111111', '#8d8d8d', '#c4c4c4', '#eeeeee'];

  return (
    <section className='self-start overflow-hidden rounded-[16px] border border-[#dfe3e7] bg-[#fbfbfb] p-5 shadow-[0_12px_30px_rgba(17,17,17,0.04)]'>
      <div className='flex flex-col gap-3 md:flex-row md:items-start md:justify-between'>
        <div className='min-w-0'>
          <h2 className='m-0 mt-1 text-[21px] font-semibold tracking-[-0.02em] text-[#111111]'>Holder concentration</h2>
        </div>
        <StatusBadge
          label={curator.vtokenBalances?.loaded ? (demoMode ? 'Demo indexer' : 'Live indexer') : 'Unavailable'}
          tone={curator.vtokenBalances?.loaded ? 'green' : 'amber'}
        />
      </div>

      {rows.length ? (
        <>
          <div className='mt-6 flex items-center justify-between gap-3'>
            <span className='text-[11px] font-bold uppercase tracking-[0.1em] text-[#8b9298]'>Distribution</span>
            <span className='text-[11px] font-medium text-[#9a9fa4]'>{rows.length} segments</span>
          </div>
          <div className='mt-2 flex h-14 overflow-hidden rounded-[12px] border border-[#111111]/10 bg-[#eef0f2] shadow-[0_1px_2px_rgba(17,17,17,0.06)]'>
            {rows.map((row, index) => (
              <span
                key={row.id}
                className='h-full min-w-0 transition-opacity hover:opacity-80'
                style={{ width: `${row.pct}%`, backgroundColor: colors[index] ?? colors[colors.length - 1] }}
                aria-label={`${row.label} ${row.pct.toFixed(2)} percent`}
              />
            ))}
          </div>

          {snapshotDrift > 0 ? (
            <p className='m-0 mt-3 rounded-[10px] border border-[#f1d9b5] bg-[#fff8ed] px-3 py-2 text-[11px] leading-4 text-[#8a5a00]'>
              Indexer snapshots differ by {formatNumber(snapshotDrift, 4)} {tokens.vtoken}. Shares use holder balances until supply catches up.
            </p>
          ) : null}

          <div className='mt-5 grid grid-cols-[20px_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 text-[10px] font-bold uppercase tracking-[0.1em] text-[#9a9fa4]'>
            <span>#</span>
            <span>Holder</span>
            <span className='text-right'>Balance</span>
            <span className='min-w-16 text-right'>Share</span>
          </div>
          <div className='mt-2 overflow-hidden rounded-[12px] border border-[#e3e6e9] bg-white'>
            {rows.map((row, index) => (
              <div
                key={row.id}
                className='grid grid-cols-[20px_minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-[#edf0f2] px-3 py-3 text-[13px] last:border-b-0 hover:bg-[#fafbfc]'
              >
                <span className='font-mono text-[11px] font-semibold text-[#a0a6ab]'>{row.id === 'other' ? '—' : String(index + 1).padStart(2, '0')}</span>
                <span className='flex min-w-0 items-center gap-2.5 font-semibold text-[#111111]'>
                  <span className='size-2.5 shrink-0 rounded-[3px]' style={{ backgroundColor: colors[index] ?? colors[colors.length - 1] }} />
                  <span className='truncate font-mono'>{row.label}</span>
                </span>
                <span className='text-right tabular-nums text-[#555555]'>{formatNumber(row.value, 4)}</span>
                <span className='inline-flex h-7 min-w-16 items-center justify-center rounded-full bg-[#f0f1f2] px-2 text-[12px] font-semibold tabular-nums text-[#555555]'>
                  {row.pct.toFixed(2)}%
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className='mt-4 rounded-[10px] border border-dashed border-[#cfcfcf] bg-white p-6 text-center'>
          <p className='m-0 text-[13px] font-semibold text-[#555555]'>No indexed {tokens.vtoken} holders yet.</p>
        </div>
      )}
    </section>
  );
}

export default function OverviewDashboard({ curator, fund }: OverviewDashboardProps) {
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const revalidator = useRevalidator();
  const refreshing = revalidator.state === 'loading';
  const config = curator.contract.vaultConfig;
  const totalSupply = curator.vtokenSupply?.totalBalance ?? 0;
  const supplyLoaded = Boolean(curator.vtokenSupply?.loaded);
  const latestPrice = curator.priceEvents?.loaded
    ? [...curator.priceEvents.items]
        .filter((event) => Number.isFinite(event.price) && event.price > 0)
        .sort((left, right) => eventSortValue(right, 0) - eventSortValue(left, 0))[0]
    : undefined;
  const latestNav = curator.dailyNav?.loaded ? curator.dailyNav.items.find((day) => Number.isFinite(day.price) && day.price > 0) : undefined;
  const vaultLabel =
    fund.name || (config?.vaultId ? `Vault ${config.vaultId}` : curator.contract.vaultId ? `Vault ${curator.contract.vaultId}` : 'Configured vault');
  const refreshedAt = config?.refreshedAt ?? curator.contract.lastCheckedAt;
  const pausedLabel = !config?.exists
    ? 'Unavailable'
    : config.emergencyStop
      ? 'Emergency stop'
      : config.depositsPaused || config.redemptionsPaused
        ? `${config.depositsPaused ? 'Deposits paused' : 'Deposits open'} / ${config.redemptionsPaused ? 'redemptions paused' : 'redemptions open'}`
        : 'Deposits and redemptions open';

  return (
    <div className='grid gap-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h1 className='m-0 text-[28px] font-semibold tracking-[-0.03em] text-[#111111]'>Overview</h1>
        </div>
        <button
          type='button'
          onClick={() => revalidator.revalidate()}
          disabled={refreshing}
          className='inline-flex h-10 items-center justify-center gap-2 rounded-[8px] border border-[#d5d5d5] bg-white px-4 text-[13px] font-semibold text-[#333333] transition hover:bg-[#f8f8f8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff5637]/35 disabled:cursor-wait disabled:opacity-60'
        >
          <RefreshCw size={14} className={refreshing ? 'motion-safe:animate-spin' : undefined} aria-hidden='true' />
          <span aria-live='polite'>{refreshing ? 'Refreshing…' : 'Refresh overview'}</span>
        </button>
      </div>
      <section className='overflow-hidden rounded-[14px] bg-[#111111] p-4 text-white sm:p-6'>
        <div className='grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center'>
          <div className='min-w-0'>
            <div className='flex flex-wrap items-center gap-3'>
              <span className='grid size-12 shrink-0 place-items-center rounded-[10px] bg-[#ff5637] text-[18px] font-black text-white'>c</span>
              <div className='min-w-0'>
                <p className='m-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#9e9e9e]'>
                  {fund.network} / {tokens.vtoken}
                </p>
                <h2 className='m-0 mt-1 truncate text-[28px] font-semibold leading-none text-white md:text-[34px]'>{vaultLabel}</h2>
              </div>
              <StatusBadge label={curator.vaultStatus} tone={statusTone(curator.vaultStatus)} />
            </div>
            <div className='mt-5 flex flex-wrap gap-2'>
              <CopyButton label='vault PDA' value={config?.vault || curator.contract.vaultPda} />
              {config?.vtokenMint ? <CopyButton label={`${tokens.vtoken} mint`} value={config.vtokenMint} /> : null}
              {config?.authority ? <CopyButton label='vault authority' value={config.authority} /> : null}
            </div>
          </div>

          <div className='grid gap-2 text-[13px] text-[#d7d7d7] lg:min-w-[320px]'>
            <div className='flex items-center justify-between gap-4 rounded-[8px] bg-white/8 px-3 py-2'>
              <span>Investor gates</span>
              <strong className='text-right text-white'>{pausedLabel}</strong>
            </div>
            <div className='flex items-center justify-between gap-4 rounded-[8px] bg-white/8 px-3 py-2'>
              <span>Refreshed</span>
              <strong className='text-right text-white'>{formatDate(refreshedAt)}</strong>
            </div>
          </div>
        </div>
      </section>

      <div className='grid gap-3 sm:grid-cols-3'>
        {latestNav ? (
          <SummaryStat label={`Daily NAV · ${formatNavDate(latestNav.date)} (UTC)`} value={formatPrice(latestNav.price)} />
        ) : (
          <SummaryStat label={`Latest ${tokens.vtoken} price`} value={formatPrice(latestPrice?.price)} />
        )}
        <SummaryStat label={`${tokens.vtoken} supply`} value={supplyLoaded ? formatNumber(totalSupply, 4) : 'Unavailable'} />
        <SummaryStat label='Token holders' value={supplyLoaded ? formatNumber(curator.vtokenSupply?.ownersCount ?? 0, 0) : 'Unavailable'} />
      </div>

      <OperationsOverview curator={curator} />

      <div className='grid items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(360px,0.6fr)]'>
        <TvlHistoryChart
          events={curator.priceEvents?.items ?? []}
          supplyError={curator.vtokenSupply?.error}
          supplyLoaded={supplyLoaded}
          totalSupply={totalSupply}
          vtokenLabel={tokens.vtoken}
        />
        <InvestorConcentration curator={curator} />
      </div>

      <ReadHealthPanel curator={curator} />
    </div>
  );
}
