import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, Clock3, Copy, ExternalLink, FileCheck2, RefreshCw, Search, X } from 'lucide-react';
import { Link, useRevalidator, useSearchParams } from 'react-router';

import { Button } from '@/components/ui/button';
import { createDemoOfframpHandoff, isDemoOfframpHandoffComplete, readDemoOfframpHandoffs, writeDemoOfframpHandoffs } from '../../app/productData';
import { tokenLabels } from '../../app/tokenLabels';
import type { CuratorState } from '../../app/types';
import { getCuratorNetwork, getCuratorRpcUrl, isLocalSolanaRpc } from '../../chain/contracts/runtime';
import CuratorFooter from './CuratorFooter';
import SolanaAddressLink from './SolanaAddressLink';
import TablePagination from './TablePagination';
import BatchSettlementWorkflow from './settlement/BatchSettlementWorkflow';
import SettlementCycleIndicator from './settlement/SettlementCycleIndicator';
import { formatSettlementCutoff, hasReachedSettlementCutoff, settlementCutoffSchedule, type SettlementCycle } from './settlement/settlementCycle';
import { useSettlementCycle } from './settlement/useSettlementCycle';
import {
  type SettlementRow,
  type SettlementTypeFilter,
  type SettlementSortKey,
  type SettlementSortState,
  MAX_SETTLEMENT_BATCH_SIZE,
  atomicUiAmount,
  remainingRaw,
  isAllPendingSettlementRow,
  isSettlementTabRow,
  settlementReadiness,
  isCleanBatchRow,
  toAmount,
  toSignedAmount,
  shortValue,
  settlementOfframpValue,
  settlementSubmittedLabel,
  settlementRowsFromProposals,
  settlementRowsFromOrders,
  settlementRowKey,
  compareSettlementRows,
  getNextSettlementSort,
  subscriptionMintBatches,
  redemptionBatches,
  mintBatchCanContinue,
  type SubscriptionMintBatch,
  type SettlementTab,
} from './settlement/settlementModel';

const pageSize = 10;

function getAriaSort(sortState: false | 'asc' | 'desc') {
  if (sortState === 'asc') return 'ascending';
  if (sortState === 'desc') return 'descending';
  return 'none';
}

function SettlementSortIcon({ sortState }: { sortState: false | 'asc' | 'desc' }) {
  if (sortState === 'asc') return <ArrowUp size={13} aria-hidden='true' />;
  if (sortState === 'desc') return <ArrowDown size={13} aria-hidden='true' />;
  return <ArrowUpDown size={13} aria-hidden='true' className='text-[#777777] opacity-70 transition group-hover:text-white group-hover:opacity-100' />;
}

function SortableSettlementHeader({
  className,
  label,
  onChange,
  sortKey,
  sortState,
}: {
  className?: string;
  label: string;
  onChange: (sortState: SettlementSortState) => void;
  sortKey: SettlementSortKey;
  sortState: SettlementSortState;
}) {
  const direction = sortState?.key === sortKey ? (sortState.desc ? 'desc' : 'asc') : false;
  return (
    <th aria-sort={getAriaSort(direction)} className={`${className ?? ''} font-medium`}>
      <button
        type='button'
        onClick={() => onChange(getNextSettlementSort(sortState, sortKey))}
        className='group inline-flex max-w-full items-center gap-2 text-left transition hover:text-white'
      >
        <span className='truncate'>{label}</span>
        <SettlementSortIcon sortState={direction} />
      </button>
    </th>
  );
}

function StatusBadge({ row, cycle }: { row: SettlementRow; cycle: SettlementCycle }) {
  const { label: status, detail } = settlementReadiness(row, cycle);
  const dotClass = status === 'Settled' || status === 'Ready to approve' ? 'bg-[#20ad38]' : status === 'Off-ramped' ? 'bg-[#d97706]' : 'bg-[#f6a014]';
  return (
    <span className='inline-flex flex-col items-start gap-1'>
      <span className='inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-[#eeeeee] px-3 text-[13px] font-semibold leading-none text-[#111111]'>
        <span className={`size-2.5 rounded-full ${dotClass}`} />
        {status}
      </span>
      {detail ? <span className='whitespace-normal text-[10px] leading-4 text-[#777777]'>{detail}</span> : null}
    </span>
  );
}

function CopyAddressButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type='button'
      onClick={() => void handleCopy()}
      className='grid size-7 shrink-0 place-items-center rounded-[6px] text-[#a7a7a7] hover:bg-[#eeeeee] hover:text-[#555555]'
      aria-label='Copy investor wallet'
      title={copied ? 'Copied' : 'Copy investor wallet'}
    >
      <Copy size={14} aria-hidden='true' />
    </button>
  );
}

function MobileSettlementField({ label, strong, value }: { label: string; strong?: boolean; value: string }) {
  return (
    <span className='min-w-0'>
      <span className='block text-[10px] font-black uppercase tracking-[0.08em] text-[#9e9e9e]'>{label}</span>
      <strong className={`mt-1 block truncate text-[12px] ${strong ? 'font-semibold text-[#111111]' : 'font-medium text-[#555555]'}`}>{value}</strong>
    </span>
  );
}

function TransactionLink({ signature }: { signature?: string }) {
  if (!signature) return <span className='text-[#999999]'>Not indexed</span>;
  const network = getCuratorNetwork();
  const href = network === 'localnet' ? undefined : `https://solscan.io/tx/${signature}${network === 'mainnet' ? '' : `?cluster=${network}`}`;
  if (!href)
    return (
      <span className='font-mono text-[11px] text-[#777777]' title={signature}>
        {shortValue(signature)}
      </span>
    );
  return (
    <a
      href={href}
      target='_blank'
      rel='noreferrer'
      className='inline-flex max-w-full items-center gap-1 font-mono text-[11px] text-[#555555] underline decoration-[#c4c4c4] underline-offset-2 hover:text-[#ff5637]'
      title={`Open ${signature} in Solscan`}
    >
      <span className='truncate'>{shortValue(signature)}</span>
      <ExternalLink size={12} className='shrink-0' aria-hidden='true' />
    </a>
  );
}

function OfframpStatusPanel({
  pendingRows,
  needsInfoRows,
  stablecoinLabel,
}: {
  pendingRows: SettlementRow[];
  needsInfoRows: SettlementRow[];
  stablecoinLabel: string;
}) {
  if (!pendingRows.length && !needsInfoRows.length) return null;

  const pendingValue = pendingRows.reduce((sum, row) => sum + settlementOfframpValue(row), 0);
  const needsInfoValue = needsInfoRows.reduce((sum, row) => sum + settlementOfframpValue(row), 0);
  const handoffHref = `/curator/settlements?handoff=${encodeURIComponent(
    needsInfoRows
      .map((row) => row.proposalAccount)
      .filter((value): value is string => Boolean(value))
      .join(',')
  )}`;
  const renderRows = (rows: SettlementRow[]) => (
    <div className='divide-y divide-[#e9eef1]'>
      {rows.slice(0, 3).map((row) => (
        <div key={settlementRowKey(row)} className='flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0'>
          <div className='min-w-0'>
            <strong className='block truncate text-[12px] font-semibold text-[#222222]'>Proposal {shortValue(row.proposalAccount || row.id)}</strong>
            <span className='mt-0.5 block truncate font-mono text-[10px] text-[#8a8a8a]'>{shortValue(row.investor)}</span>
          </div>
          <span className='shrink-0 text-[12px] font-semibold text-[#222222]'>{toAmount(settlementOfframpValue(row), stablecoinLabel)}</span>
        </div>
      ))}
    </div>
  );

  return (
    <section className='grid gap-4 rounded-[12px] border border-[#dedede] bg-white p-5'>
      <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <p className='m-0 text-[11px] font-black uppercase tracking-[0.1em] text-[#777777]'>Off-ramp status</p>
          <h3 className='m-0 mt-1 text-[18px] font-semibold text-[#111111]'>Track transfer progress</h3>
          <p className='m-0 mt-1 max-w-2xl text-[13px] leading-5 text-[#666666]'>
            Keep the next treasury action and the post-transfer records visible from the settlement queue.
          </p>
        </div>
        <span className='inline-flex h-8 w-fit items-center rounded-full bg-[#f3f3f3] px-3 text-[12px] font-semibold text-[#555555]'>
          {pendingRows.length + needsInfoRows.length} active item{pendingRows.length + needsInfoRows.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className='grid gap-3 lg:grid-cols-2'>
        {pendingRows.length ? (
          <article className='grid gap-4 rounded-[10px] border border-[#d9e7f2] bg-[#f7fbfe] p-4'>
            <div className='flex items-start justify-between gap-3'>
              <div className='flex min-w-0 items-center gap-2'>
                <span className='grid size-8 shrink-0 place-items-center rounded-full bg-[#e8f2f9] text-[#31739e]'>
                  <Clock3 size={16} aria-hidden='true' />
                </span>
                <div className='min-w-0'>
                  <h4 className='m-0 text-[14px] font-semibold text-[#222222]'>Pending off-ramps</h4>
                  <p className='m-0 mt-0.5 text-[11px] text-[#6e7f89]'>Ready for the transfer step</p>
                </div>
              </div>
              <span className='inline-flex h-7 shrink-0 items-center rounded-full bg-white px-2.5 text-[11px] font-semibold text-[#31739e]'>
                {pendingRows.length}
              </span>
            </div>
            <div>
              <strong className='block text-[22px] font-semibold tracking-[-0.02em] text-[#111111]'>{toAmount(pendingValue, stablecoinLabel)}</strong>
              <span className='mt-0.5 block text-[11px] text-[#6e7f89]'>Subscription amount to transfer</span>
            </div>
            {renderRows(pendingRows)}
            {pendingRows.length > 3 ? <span className='text-[11px] text-[#6e7f89]'>+ {pendingRows.length - 3} more pending</span> : null}
            <Link
              to='/curator/management#offramp-kickoff'
              className='inline-flex h-9 w-fit items-center justify-center gap-2 rounded-[8px] border border-[#31739e] bg-white px-3 text-[12px] font-semibold text-[#245b7d] hover:bg-[#e8f2f9]'
            >
              Open off-ramp
              <ArrowRight size={14} aria-hidden='true' />
            </Link>
          </article>
        ) : null}

        {needsInfoRows.length ? (
          <article className='grid gap-4 rounded-[10px] border border-[#f1d9d4] bg-[#fff9f7] p-4'>
            <div className='flex items-start justify-between gap-3'>
              <div className='flex min-w-0 items-center gap-2'>
                <span className='grid size-8 shrink-0 place-items-center rounded-full bg-[#fdece8] text-[#c14c3e]'>
                  <FileCheck2 size={16} aria-hidden='true' />
                </span>
                <div className='min-w-0'>
                  <h4 className='m-0 text-[14px] font-semibold text-[#222222]'>Completed off-ramps</h4>
                  <p className='m-0 mt-0.5 text-[11px] text-[#8b716c]'>Needs confirmation records</p>
                </div>
              </div>
              <span className='inline-flex h-7 shrink-0 items-center rounded-full bg-white px-2.5 text-[11px] font-semibold text-[#b44436]'>
                {needsInfoRows.length}
              </span>
            </div>
            <div>
              <strong className='block text-[22px] font-semibold tracking-[-0.02em] text-[#111111]'>{toAmount(needsInfoValue, stablecoinLabel)}</strong>
              <span className='mt-0.5 block text-[11px] text-[#8b716c]'>Recorded on-chain, waiting for handoff details</span>
            </div>
            {renderRows(needsInfoRows)}
            {needsInfoRows.length > 3 ? <span className='text-[11px] text-[#8b716c]'>+ {needsInfoRows.length - 3} more need information</span> : null}
            <Link
              to={handoffHref}
              className='inline-flex h-9 w-fit items-center justify-center gap-2 rounded-[8px] bg-[#171717] px-3 text-[12px] font-semibold text-white hover:bg-[#333333]'
            >
              Add confirmations
              <ArrowRight size={14} aria-hidden='true' />
            </Link>
          </article>
        ) : null}
      </div>
    </section>
  );
}

function OfframpProgressSummary({
  pendingRows,
  needsInfoRows,
  readyToMintBatches,
  onOpenMintFlow,
}: {
  pendingRows: SettlementRow[];
  needsInfoRows: SettlementRow[];
  readyToMintBatches: Array<{ snapshotId: string; rows: SettlementRow[] }>;
  onOpenMintFlow: () => void;
}) {
  const offRampCount = pendingRows.length + needsInfoRows.length;
  const mintCount = readyToMintBatches.length;

  return (
    <div className='grid gap-3 rounded-[10px] border border-[#e3e3e3] bg-white p-4'>
      <div>
        <span className='block text-[11px] font-black uppercase tracking-[0.08em] text-[#999999]'>Next steps</span>
        <p className='m-0 mt-1 text-[13px] leading-5 text-[#666666]'>Choose where to continue the subscription operation.</p>
      </div>
      <div className='grid gap-2 sm:grid-cols-2'>
        <Link
          to='/curator/management#offramp-kickoff'
          aria-label='Go to off-ramp batches'
          className='group flex min-h-16 items-center justify-between gap-3 rounded-[9px] border border-[#d9e7f2] bg-[#f7fbfe] px-3 py-3 text-left transition hover:border-[#31739e] hover:bg-[#eef7fc] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#31739e]/30'
        >
          <span className='min-w-0'>
            <strong className='block text-[13px] font-semibold text-[#222222]'>Off-ramp batches</strong>
            <span className='mt-0.5 block text-[11px] text-[#6e7f89]'>
              {offRampCount} active item{offRampCount === 1 ? '' : 's'}
            </span>
          </span>
          <ArrowRight size={15} className='shrink-0 text-[#31739e] transition-transform group-hover:translate-x-0.5' aria-hidden='true' />
        </Link>
        <button
          type='button'
          onClick={onOpenMintFlow}
          disabled={!mintCount}
          aria-label='Go to mint flow'
          className={`group flex min-h-16 items-center justify-between gap-3 rounded-[9px] border px-3 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[#238346]/30 ${mintCount ? 'border-[#cdebdc] bg-[#f2fcf6] hover:border-[#238346] hover:bg-[#ebf9f0]' : 'cursor-not-allowed border-[#e3e3e3] bg-[#f7f7f7] opacity-55'}`}
        >
          <span className='min-w-0'>
            <strong className='block text-[13px] font-semibold text-[#222222]'>Mint flow</strong>
            <span className='mt-0.5 block text-[11px] text-[#68806f]'>
              {mintCount ? `${mintCount} batch${mintCount === 1 ? '' : 'es'} to complete` : 'No batches to complete'}
            </span>
          </span>
          <ArrowRight size={15} className='shrink-0 text-[#238346] transition-transform group-hover:translate-x-0.5' aria-hidden='true' />
        </button>
      </div>
    </div>
  );
}

export default function SpcSettlementScreen({ curator, isSubmitting }: { curator: CuratorState; isSubmitting: boolean }) {
  const revalidator = useRevalidator();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const activeTab: SettlementTab =
    requestedTab === 'pending-all' || requestedTab === 'history' || requestedTab === 'pending'
      ? requestedTab
      : searchParams.has('batch')
        ? 'history'
        : 'pending';
  const setActiveTab = (tab: SettlementTab) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', tab);
    setSearchParams(nextParams);
  };
  const { now, cycle } = useSettlementCycle();
  const isHistoryTab = activeTab === 'history';
  const [typeFilter, setTypeFilter] = useState<SettlementTypeFilter>('Subscribe');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<SettlementSortState>({ key: 'submitted', desc: true });
  const [page, setPage] = useState(1);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [preparedBatchKeys, setPreparedBatchKeys] = useState<string[]>([]);
  const reopenedSnapshotId = searchParams.get('batch') ?? '';
  const processedHandoffKey = useRef('');
  const tokens = tokenLabels(curator.contract.vaultConfig);
  const sourceRows = useMemo(
    () =>
      curator.proposals?.items
        ? settlementRowsFromProposals(curator.proposals.items, tokens.stablecoin)
        : settlementRowsFromOrders([...curator.queues.subscriptions, ...curator.queues.redemptions], tokens.stablecoin),
    [curator.proposals?.items, curator.queues.redemptions, curator.queues.subscriptions, tokens.stablecoin]
  );
  const mintBatches = useMemo(() => subscriptionMintBatches(sourceRows), [sourceRows]);
  // Store only the batch identity in the URL; always use fresh proposal state.
  const redemptionBatchList = useMemo(() => redemptionBatches(sourceRows), [sourceRows]);
  const reopenedBatch = [...mintBatches, ...redemptionBatchList].find((batch) => batch.snapshotId === reopenedSnapshotId);
  const handoffAccountsParam = searchParams.get('handoff') ?? '';
  const handoffAccounts = useMemo(
    () =>
      new Set(
        handoffAccountsParam
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
      ),
    [handoffAccountsParam]
  );
  const localOracleDemo = isLocalSolanaRpc(getCuratorRpcUrl());
  const demoOfframpHandoffs = useMemo(() => (localOracleDemo ? readDemoOfframpHandoffs() : {}), [curator.contract.lastSimulation, localOracleDemo]);
  useEffect(() => {
    if (!localOracleDemo) return;
    const autoCompleteRows = sourceRows.filter((row) => row.type === 'Subscribe' && row.status === 'Off-ramped' && row.proposalAccount);
    if (!autoCompleteRows.length) return;
    const current = readDemoOfframpHandoffs();
    const missing = autoCompleteRows.filter((row) => !current[row.proposalAccount!]);
    if (!missing.length) return;
    const next = { ...current };
    missing.forEach((row) => {
      next[row.proposalAccount!] = createDemoOfframpHandoff();
    });
    writeDemoOfframpHandoffs(next);
  }, [localOracleDemo, sourceRows]);
  const readyToMintBatches = useMemo(
    () =>
      mintBatches
        .filter(mintBatchCanContinue)
        .filter(({ rows }) =>
          rows.every((row) => row.status === 'Settled' || !localOracleDemo || isDemoOfframpHandoffComplete(demoOfframpHandoffs[row.proposalAccount!]))
        ),
    [demoOfframpHandoffs, localOracleDemo, mintBatches]
  );
  const pendingOfframpRows = useMemo(() => {
    return sourceRows.filter(
      (row) =>
        row.type === 'Subscribe' &&
        row.status === 'Pending' &&
        hasReachedSettlementCutoff(row.submittedAt, cycle) &&
        row.proposalAccount &&
        row.depositSnapshotAccount &&
        (row.snapshotSealed === true || Boolean(row.snapshotSealedTimestamp)) &&
        remainingRaw(row.proposalAmountRaw, row.nettedAmountRaw) > 0n
    );
  }, [sourceRows, cycle]);
  const pendingExternalHandoffRows = useMemo(() => {
    if (!localOracleDemo) return [];
    return sourceRows.filter(
      (row) =>
        row.type === 'Subscribe' &&
        row.status === 'Off-ramped' &&
        row.proposalAccount &&
        !isDemoOfframpHandoffComplete(demoOfframpHandoffs[row.proposalAccount])
    );
  }, [demoOfframpHandoffs, localOracleDemo, sourceRows]);

  useEffect(() => {
    const handoffKey = Array.from(handoffAccounts).sort().join(',');
    if (!handoffKey || processedHandoffKey.current === handoffKey) return;
    const rows = sourceRows.filter((row) => row.type === 'Subscribe' && row.proposalAccount && handoffAccounts.has(row.proposalAccount));
    const snapshotId = rows.find((row) => row.batchSnapshotId != null)?.batchSnapshotId;
    if (!rows.length || snapshotId == null) return;
    processedHandoffKey.current = handoffKey;
    setSelectedKeys([]);
    setPreparedBatchKeys([]);
    setTypeFilter('Subscribe');
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('handoff');
    nextParams.set('batch', String(snapshotId));
    nextParams.set('tab', 'history');
    setSearchParams(nextParams, { replace: true });
  }, [handoffAccounts, searchParams, setSearchParams, sourceRows]);
  const pendingRows = useMemo(() => sourceRows.filter((row) => isSettlementTabRow(row, 'pending', cycle)), [sourceRows, cycle]);
  const allPendingRows = useMemo(() => sourceRows.filter(isAllPendingSettlementRow), [sourceRows]);
  const batchCandidateRows = useMemo(() => sourceRows.filter(isCleanBatchRow), [sourceRows]);
  const summaryRows = activeTab === 'pending-all' ? allPendingRows : pendingRows;
  const readySubscriptions = pendingRows.filter((row) => row.type === 'Subscribe' && isCleanBatchRow(row));
  const waitingSubscriptions = allPendingRows.filter(
    (row) => row.type === 'Subscribe' && Number.isFinite(Date.parse(row.submittedAt ?? '')) && !hasReachedSettlementCutoff(row.submittedAt, cycle)
  );
  const selectedRows = useMemo(() => batchCandidateRows.filter((row) => selectedKeys.includes(settlementRowKey(row))), [batchCandidateRows, selectedKeys]);
  const preparedRows = useMemo(
    () => reopenedBatch?.rows ?? (reopenedSnapshotId ? [] : sourceRows.filter((row) => preparedBatchKeys.includes(settlementRowKey(row)))),
    [preparedBatchKeys, reopenedBatch, reopenedSnapshotId, sourceRows]
  );
  const pendingSummary = useMemo(() => {
    const subscriptions = summaryRows.filter((row) => row.type === 'Subscribe');
    const redemptions = summaryRows.filter((row) => row.type === 'Redeem');
    const batchReady = activeTab === 'pending-all' ? batchCandidateRows : pendingRows.filter(isCleanBatchRow);
    return {
      subscriptionsCount: subscriptions.length,
      redemptionsCount: redemptions.length,
      batchReadyCount: batchReady.length,
      netValue: subscriptions.reduce((sum, row) => sum + row.amountValue, 0) - redemptions.reduce((sum, row) => sum + row.amountValue, 0),
    };
  }, [activeTab, batchCandidateRows, pendingRows, summaryRows]);
  const visibleRows = useMemo(
    () =>
      sourceRows
        .filter((row) => {
          const matchesTab = isSettlementTabRow(row, activeTab, cycle);
          const matchesType = typeFilter === 'all' || row.type === typeFilter;
          const query = searchQuery.trim().toLowerCase();
          const matchesSearch =
            !query ||
            row.id.toLowerCase().includes(query) ||
            row.investor.toLowerCase().includes(query) ||
            Boolean(row.proposalAccount?.toLowerCase().includes(query)) ||
            row.type.toLowerCase().includes(query) ||
            row.status.toLowerCase().includes(query) ||
            settlementReadiness(row, cycle).label.toLowerCase().includes(query) ||
            Boolean(row.transactionId?.toLowerCase().includes(query));
          return matchesTab && matchesType && matchesSearch;
        })
        .sort((left, right) => {
          if (!sortState) return left.sequence - right.sequence;
          const comparison =
            sortState.key === 'status'
              ? settlementReadiness(left, cycle).label.localeCompare(settlementReadiness(right, cycle).label) || left.sequence - right.sequence
              : compareSettlementRows(left, right, sortState.key);
          return sortState.desc ? -comparison : comparison;
        }),
    [activeTab, cycle, searchQuery, sortState, sourceRows, typeFilter]
  );
  const pageCount = Math.max(Math.ceil(visibleRows.length / pageSize), 1);
  const pageRows = visibleRows.slice((page - 1) * pageSize, page * pageSize);
  const pendingValue = summaryRows.reduce((sum, row) => sum + row.amountValue, 0);
  const proposalReadError = curator.proposals?.loaded === false ? curator.proposals.error || 'Proposal data is unavailable.' : undefined;
  const isRetrying = revalidator.state !== 'idle';
  const selectedBatchRowType = selectedRows[0]?.type;
  const settlementBatchLimitReached = selectedBatchRowType === 'Subscribe' && selectedRows.length >= MAX_SETTLEMENT_BATCH_SIZE;
  const batchSelectionRowType = selectedBatchRowType ?? (typeFilter === 'all' ? undefined : typeFilter);
  const batchSelectionType = batchSelectionRowType === 'Subscribe' ? 'subscriptions' : batchSelectionRowType === 'Redeem' ? 'redemptions' : null;

  useEffect(() => {
    setPage(1);
  }, [activeTab, searchQuery, sortState, typeFilter]);

  useEffect(() => {
    const available = new Set(batchCandidateRows.map(settlementRowKey));
    const rowTypes = new Map(batchCandidateRows.map((row) => [settlementRowKey(row), row.type]));
    setSelectedKeys((current) => {
      const availableKeys = current.filter((key) => available.has(key));
      const selectedType = availableKeys.length ? rowTypes.get(availableKeys[0]) : undefined;
      return selectedType ? availableKeys.filter((key) => rowTypes.get(key) === selectedType) : availableKeys;
    });
    setPage((current) => Math.min(current, pageCount));
  }, [batchCandidateRows, pageCount]);

  const toggleRow = (row: SettlementRow) => {
    if (preparedBatchKeys.length || !isCleanBatchRow(row) || proposalReadError) return;
    const key = settlementRowKey(row);
    setSelectedKeys((current) => {
      const currentRows = batchCandidateRows.filter((candidate) => current.includes(settlementRowKey(candidate)));
      const selectedType = currentRows[0]?.type;
      if (selectedType && selectedType !== row.type && !current.includes(key)) return current;
      if (row.type === 'Subscribe' && !current.includes(key) && currentRows.length >= MAX_SETTLEMENT_BATCH_SIZE) return current;
      return current.includes(key) ? current.filter((value) => value !== key) : [...current, key];
    });
  };
  const prepareBatch = () => {
    if (!selectedRows.length || !batchSelectionRowType || proposalReadError) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('batch');
    setSearchParams(nextParams, { replace: true });
    setPreparedBatchKeys(selectedRows.map(settlementRowKey));
  };
  const clearSelection = () => {
    setSelectedKeys([]);
    setPreparedBatchKeys([]);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('batch');
    setSearchParams(nextParams, { replace: true });
  };
  const openMintBatch = (batch: SubscriptionMintBatch) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('batch', batch.snapshotId);
    nextParams.set('tab', 'history');
    setSearchParams(nextParams);
    setSelectedKeys([]);
    setPreparedBatchKeys([]);
    setTypeFilter(batch.rows[0]?.type ?? 'Subscribe');
  };

  const batchForHistoryRow = (row: SettlementRow) => {
    if (row.batchSnapshotId == null) return null;
    const batches = row.type === 'Subscribe' ? mintBatches : redemptionBatchList;
    return batches.find((batch) => batch.snapshotId === String(row.batchSnapshotId)) ?? null;
  };

  const openSettlementRow = (row: SettlementRow) => {
    if (!isHistoryTab && isCleanBatchRow(row)) {
      toggleRow(row);
      return;
    }
    const batch = batchForHistoryRow(row);
    if (batch) openMintBatch(batch);
  };

  const isSettlementRowInteractive = (row: SettlementRow) => (!isHistoryTab && isCleanBatchRow(row)) || Boolean(batchForHistoryRow(row));

  const handleSettlementRowKeyDown = (event: ReactKeyboardEvent<HTMLElement>, row: SettlementRow) => {
    if (!isSettlementRowInteractive(row) || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    openSettlementRow(row);
  };

  return (
    <section className='grid min-w-0 gap-6'>
      <div className='grid gap-4'>
        <SettlementCycleIndicator
          cycle={cycle}
          now={now}
          readyCount={readySubscriptions.length + pendingOfframpRows.length}
          waitingCount={waitingSubscriptions.length}
          unavailable={Boolean(proposalReadError)}
        />
        <div className='grid gap-4 rounded-[12px] border border-[#dedede] bg-[#fbfbfb] p-5'>
          <div>
            <h2 className='m-0 mt-1 text-[22px] font-semibold text-[#111111]'>Settlement queue</h2>
            <p className='m-0 mt-1 max-w-2xl text-[13px] leading-5 text-[#777777]'>
              Pending shows requests submitted between the previous and the last cutoff ({settlementCutoffSchedule(cycle.intervalMinutes)}). Later requests join
              the {cycle.intervalMinutes === null ? 'next business day’s' : 'next'} batch.
            </p>
          </div>
          <div className='grid gap-3 xl:grid-cols-2'>
            <div className='rounded-[10px] border border-[#e3e3e3] bg-white px-4 py-3'>
              <span className='block text-[11px] font-black uppercase tracking-[0.08em] text-[#999999]'>
                {activeTab === 'pending-all' ? 'All pending settlement' : 'Pending settlement · cutoff reached'}
              </span>
              <strong className='mt-1 block text-[22px] font-semibold text-[#111111]'>
                {proposalReadError ? 'Unavailable' : toAmount(pendingValue, tokens.stablecoin)}
              </strong>
              <div className='mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-[#777777]'>
                <span>
                  {proposalReadError ? '—' : `${pendingSummary.subscriptionsCount} subscription${pendingSummary.subscriptionsCount === 1 ? '' : 's'}`}
                </span>
                <span>{proposalReadError ? '—' : `${pendingSummary.redemptionsCount} redemption${pendingSummary.redemptionsCount === 1 ? '' : 's'}`}</span>
                <span>{proposalReadError ? '—' : `${summaryRows.length} total requests`}</span>
              </div>
              <div className='mt-2 flex items-center justify-between border-t border-[#eeeeee] pt-2 text-[12px]'>
                <span className='text-[#777777]'>Net flow</span>
                <strong
                  className={`font-semibold ${proposalReadError ? 'text-[#777777]' : pendingSummary.netValue > 0 ? 'text-[#238346]' : pendingSummary.netValue < 0 ? 'text-[#b44436]' : 'text-[#555555]'}`}
                >
                  {proposalReadError
                    ? '—'
                    : `${pendingSummary.netValue > 0 ? 'Positive' : pendingSummary.netValue < 0 ? 'Negative' : 'Balanced'} · ${toSignedAmount(pendingSummary.netValue, tokens.stablecoin).replace(/^\+/, '')}`}
                </strong>
              </div>
              <div className='mt-3 flex items-center justify-between border-t border-[#eeeeee] pt-2 text-[12px]'>
                <span className='text-[#777777]'>Ready to batch</span>
                <strong className='font-semibold text-[#333333]'>
                  {proposalReadError ? '—' : `${pendingSummary.batchReadyCount} of ${summaryRows.length}`}
                </strong>
              </div>
            </div>
            {pendingOfframpRows.length || pendingExternalHandoffRows.length || readyToMintBatches.length ? (
              <OfframpProgressSummary
                pendingRows={pendingOfframpRows}
                needsInfoRows={pendingExternalHandoffRows}
                readyToMintBatches={readyToMintBatches}
                onOpenMintFlow={() => {
                  const batch = readyToMintBatches[0];
                  if (batch) openMintBatch(batch);
                }}
              />
            ) : null}
          </div>
        </div>

        <div className='border-b border-[#d0d0d0]'>
          <nav aria-label='Settlement views' className='flex min-h-[52px] flex-wrap items-end gap-x-6'>
            {(
              [
                { tab: 'pending', label: 'Pending', count: pendingRows.length },
                { tab: 'pending-all', label: 'Pending (All)', count: allPendingRows.length },
                { tab: 'history', label: 'History', count: null },
              ] as const
            ).map(({ tab, label, count }) => (
              <button
                key={tab}
                type='button'
                onClick={() => setActiveTab(tab)}
                aria-current={activeTab === tab ? 'page' : undefined}
                className={`-mb-px inline-flex h-[52px] items-center gap-2 px-1 text-[15px] sm:text-[17px] ${activeTab === tab ? 'border-b-2 border-[#ff5637] font-semibold text-[#111111]' : 'font-medium text-[#777777]'}`}
              >
                {label}
                {count !== null ? (
                  <span className='rounded-full bg-[#eeeeee] px-2 py-0.5 text-[11px] text-[#555555]'>{proposalReadError ? '—' : count}</span>
                ) : null}
              </button>
            ))}
          </nav>
        </div>

        {!isHistoryTab ? (
          <p className='m-0 text-[12px] leading-5 text-[#777777]'>
            {activeTab === 'pending-all'
              ? 'All pending requests, including older requests, the next cycle, and requests already in a batch. Requests not yet in a batch can be added to a batch here.'
              : `Requests submitted from ${formatSettlementCutoff(cycle.previousCutoff)} to ${formatSettlementCutoff(cycle.lastCutoff)}. See Pending (All) for other pending requests.`}
          </p>
        ) : null}

        <div className='grid min-w-0 gap-3 xl:grid-cols-[minmax(260px,1fr)_auto_auto] xl:items-center'>
          <label className='flex h-10 min-w-0 items-center gap-2 rounded-[4px] border border-[#dddddd] bg-[#fbfbfb] px-4 text-[#9a9a9a] focus-within:border-[#ff5637] focus-within:ring-2 focus-within:ring-[#ff5637]/20'>
            <Search size={16} aria-hidden='true' />
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
              className='min-w-0 flex-1 bg-transparent text-[14px] font-normal text-[#1b1a1a] outline-none placeholder:text-[#9a9a9a]'
              placeholder='Search wallet, type, transaction'
              type='search'
            />
          </label>
          <div className='inline-flex h-10 w-fit max-w-full items-center gap-1 overflow-x-auto rounded-[20px] bg-white p-1'>
            {[
              ['all', 'All'],
              ['Subscribe', 'Subscriptions'],
              ['Redeem', 'Redemptions'],
            ].map(([value, label]) => {
              const filterRowType = value === 'Subscribe' || value === 'Redeem' ? value : undefined;
              const filterLocked = Boolean(selectedBatchRowType && filterRowType && filterRowType !== selectedBatchRowType);
              return (
                <button
                  key={value}
                  type='button'
                  onClick={() => setTypeFilter(value as SettlementTypeFilter)}
                  disabled={filterLocked}
                  className={`h-8 rounded-full px-3 text-[14px] ${typeFilter === value ? 'bg-[#ff5637] font-semibold text-white' : 'font-medium text-[#8c8c8c] hover:bg-[#f4f4f4]'} disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {proposalReadError ? (
          <div
            role='alert'
            className='flex flex-col gap-3 rounded-[10px] border border-[#f0d1d1] bg-[#fff7f7] p-4 text-[13px] leading-5 text-[#8a1f1f] sm:flex-row sm:items-start sm:justify-between'
          >
            <div className='flex items-start gap-3'>
              <AlertTriangle size={18} className='mt-0.5 shrink-0' aria-hidden='true' />
              <div>
                <strong className='block font-semibold'>Settlement queue unavailable</strong>
                <p className='m-0 mt-1'>
                  The queue did not load, so the zero state below is not a reliable count. Retry before reviewing or batching requests.
                </p>
                <p className='m-0 mt-1 text-[12px] text-[#a04a4a]'>{proposalReadError}</p>
              </div>
            </div>
            <Button
              type='button'
              variant='outline'
              onClick={() => revalidator.revalidate()}
              disabled={isRetrying}
              className='h-9 shrink-0 rounded-[8px] border-[#8a1f1f] bg-white px-3 text-[12px] font-semibold text-[#8a1f1f] hover:bg-[#fff0f0]'
            >
              <RefreshCw size={14} className={isRetrying ? 'animate-spin' : ''} aria-hidden='true' />
              {isRetrying ? 'Retrying…' : 'Retry queue'}
            </Button>
          </div>
        ) : null}

        {proposalReadError ? (
          <div className='rounded-[10px] border border-dashed border-[#d4d4d4] bg-[#fbfbfb] p-8 text-center'>
            <strong className='block text-[15px] font-semibold text-[#555555]'>Requests will appear here after the queue reconnects</strong>
            <span className='mt-1 block text-[13px] text-[#888888]'>Use Retry queue above to load the current cycle.</span>
          </div>
        ) : (
          <div className='min-w-0 overflow-hidden rounded-[8px] bg-[#fbfbfb]'>
            <div className='grid gap-3 p-3 md:hidden'>
              {pageRows.length ? (
                pageRows.map((row) => {
                  const rowInteractive = isSettlementRowInteractive(row);
                  return (
                    <article
                      key={settlementRowKey(row)}
                      className={`grid gap-3 rounded-[10px] border border-[#eeeeee] bg-white p-4 ${rowInteractive ? 'cursor-pointer transition hover:border-[#ffb3a5] hover:shadow-sm' : ''}`}
                      onClick={(event) => {
                        if (event.target instanceof HTMLElement && event.target.closest('a,button,input')) return;
                        openSettlementRow(row);
                      }}
                      onKeyDown={(event) => handleSettlementRowKeyDown(event, row)}
                      role={rowInteractive ? 'button' : undefined}
                      tabIndex={rowInteractive ? 0 : undefined}
                      title={rowInteractive ? (isHistoryTab ? 'Click to open this batch' : 'Click to select this request for a batch') : undefined}
                    >
                      <div className='flex items-start justify-between gap-3'>
                        <div className='flex min-w-0 items-start gap-3'>
                          {!isHistoryTab ? (
                            <input
                              type='checkbox'
                              checked={selectedKeys.includes(settlementRowKey(row))}
                              onChange={() => toggleRow(row)}
                              disabled={
                                !isCleanBatchRow(row) ||
                                preparedBatchKeys.length > 0 ||
                                Boolean(selectedBatchRowType && selectedBatchRowType !== row.type) ||
                                (settlementBatchLimitReached && !selectedKeys.includes(settlementRowKey(row)))
                              }
                              aria-label={`Select ${row.type.toLowerCase()} for batch`}
                              className='mt-1 size-4 accent-[#ff5637] disabled:cursor-not-allowed disabled:opacity-35'
                            />
                          ) : null}
                          <div className='min-w-0 flex-1'>
                            <span className='block text-[10px] font-black uppercase tracking-[0.08em] text-[#9e9e9e]'>Proposal ID</span>
                            {row.proposalAccount ? (
                              <SolanaAddressLink
                                address={row.proposalAccount}
                                title={row.proposalAccount}
                                className='mt-1 block min-w-0 max-w-full font-mono text-[12px] leading-4 text-[#555555]'
                              >
                                {shortValue(row.proposalAccount)}
                              </SolanaAddressLink>
                            ) : (
                              <span className='mt-1 block text-[12px] text-[#999999]'>Not indexed</span>
                            )}
                            <div className='mt-1 flex min-w-0 items-center gap-2'>
                              <SolanaAddressLink
                                address={row.investor}
                                title={row.investor}
                                className='min-w-0 flex-1 font-mono text-[11px] leading-4 text-[#888888]'
                              >
                                Investor {shortValue(row.investor)}
                              </SolanaAddressLink>
                              <CopyAddressButton value={row.investor} />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className='grid grid-cols-2 gap-3 text-[12px]'>
                        <MobileSettlementField label='Type' value={row.type} />
                        <MobileSettlementField label={`Amount (${tokens.stablecoin})`} value={row.amountLabel} strong />
                        {activeTab === 'history' ? <MobileSettlementField label='NAV at Settlement' value={row.nav} /> : null}
                        <MobileSettlementField
                          label={isHistoryTab ? 'Completed on' : 'Submitted on'}
                          value={settlementSubmittedLabel(isHistoryTab ? row.settledAt : row.submittedAt)}
                        />
                        <MobileSettlementField label='Transaction ID' value={row.transactionId ? shortValue(row.transactionId) : 'Not indexed'} />
                      </div>
                      <div className='flex items-center justify-between gap-3'>
                        <StatusBadge row={row} cycle={cycle} />
                        <TransactionLink signature={row.transactionId} />
                      </div>
                    </article>
                  );
                })
              ) : (
                <div className='rounded-[10px] border border-[#eeeeee] bg-white p-6 text-center text-[13px] font-semibold text-[#777777]'>
                  {activeTab === 'pending'
                    ? 'No requests from a completed cycle match these filters. Check Pending (All) for waiting subscriptions.'
                    : 'No settlements match the current filters.'}
                </div>
              )}
            </div>

            <div className='hidden overflow-x-auto md:block'>
              <table className='w-full min-w-[1030px] table-fixed border-separate border-spacing-0 overflow-hidden rounded-t-[8px] text-left'>
                <colgroup>
                  {!isHistoryTab ? <col className='w-[56px]' /> : null}
                  <col className='w-[250px]' />
                  <col className='w-[115px]' />
                  <col className='w-[150px]' />
                  {activeTab === 'history' ? <col className='w-[150px]' /> : null}
                  <col className='w-[150px]' />
                  <col className='w-[180px]' />
                  <col className='w-[220px]' />
                </colgroup>
                <thead>
                  <tr className='h-10 bg-[#1b1a1a] text-[12px] font-medium text-[#c4c4c4]'>
                    {!isHistoryTab ? (
                      <th className='px-4'>
                        <span className='sr-only'>Select</span>
                      </th>
                    ) : null}
                    <SortableSettlementHeader label='Proposal ID' sortKey='proposal' sortState={sortState} onChange={setSortState} className='px-6' />
                    <SortableSettlementHeader label='Type' sortKey='type' sortState={sortState} onChange={setSortState} className='px-6' />
                    <SortableSettlementHeader
                      label={`Amount (${tokens.stablecoin})`}
                      sortKey='amount'
                      sortState={sortState}
                      onChange={setSortState}
                      className='px-6'
                    />
                    {activeTab === 'history' ? (
                      <SortableSettlementHeader
                        label='NAV at Settlement'
                        sortKey='nav'
                        sortState={sortState}
                        onChange={setSortState}
                        className='whitespace-nowrap px-4'
                      />
                    ) : null}
                    <SortableSettlementHeader
                      label={isHistoryTab ? 'Completed on' : 'Submitted on'}
                      sortKey='submitted'
                      sortState={sortState}
                      onChange={setSortState}
                      className='px-6'
                    />
                    <th className='px-6 font-medium'>Transaction ID</th>
                    <SortableSettlementHeader label='Status' sortKey='status' sortState={sortState} onChange={setSortState} className='rounded-tr-[8px] px-3' />
                  </tr>
                </thead>
                <tbody className='bg-[#fbfbfb]'>
                  {pageRows.map((row) => {
                    const rowInteractive = isSettlementRowInteractive(row);
                    return (
                      <tr
                        key={settlementRowKey(row)}
                        className={`h-[60px] border-b border-[#eeeeee] text-[12px] text-[#555555] ${rowInteractive ? 'cursor-pointer transition hover:bg-[#fff7f4]' : ''}`}
                        onClick={(event) => {
                          if (event.target instanceof HTMLElement && event.target.closest('a,button,input')) return;
                          openSettlementRow(row);
                        }}
                        onKeyDown={(event) => handleSettlementRowKeyDown(event, row)}
                        role={rowInteractive ? 'button' : undefined}
                        tabIndex={rowInteractive ? 0 : undefined}
                        title={rowInteractive ? (isHistoryTab ? 'Click to open this batch' : 'Click to select this request for a batch') : undefined}
                      >
                        {!isHistoryTab ? (
                          <td className='border-b border-[#eeeeee] px-4'>
                            <input
                              type='checkbox'
                              checked={selectedKeys.includes(settlementRowKey(row))}
                              onChange={() => toggleRow(row)}
                              disabled={
                                !isCleanBatchRow(row) ||
                                preparedBatchKeys.length > 0 ||
                                Boolean(selectedBatchRowType && selectedBatchRowType !== row.type) ||
                                (settlementBatchLimitReached && !selectedKeys.includes(settlementRowKey(row)))
                              }
                              aria-label={`Select ${row.type.toLowerCase()} for batch`}
                              className='size-4 accent-[#ff5637] disabled:cursor-not-allowed disabled:opacity-35'
                            />
                          </td>
                        ) : null}
                        <td className='border-b border-[#eeeeee] px-6'>
                          {row.proposalAccount ? (
                            <SolanaAddressLink
                              address={row.proposalAccount}
                              title={row.proposalAccount}
                              className='block min-w-0 max-w-full font-mono text-[11px] leading-4 text-[#555555]'
                            >
                              {shortValue(row.proposalAccount)}
                            </SolanaAddressLink>
                          ) : (
                            <span className='block text-[11px] text-[#999999]'>Not indexed</span>
                          )}
                          <div className='mt-1 flex min-w-0 items-center gap-2'>
                            <SolanaAddressLink
                              address={row.investor}
                              title={row.investor}
                              className='min-w-0 flex-1 font-mono text-[11px] leading-4 text-[#888888]'
                            >
                              Investor {shortValue(row.investor)}
                            </SolanaAddressLink>
                            <CopyAddressButton value={row.investor} />
                          </div>
                        </td>
                        <td className='border-b border-[#eeeeee] px-6'>
                          <span className='inline-flex h-7 items-center rounded-full bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#111111]'>
                            {row.type}
                          </span>
                        </td>
                        <td className='border-b border-[#eeeeee] px-6 text-[12px] font-semibold text-[#111111]'>{row.amountLabel}</td>
                        {activeTab === 'history' ? <td className='border-b border-[#eeeeee] px-4 text-[12px]'>{row.nav}</td> : null}
                        <td className='border-b border-[#eeeeee] px-6 text-[12px]'>
                          {settlementSubmittedLabel(isHistoryTab ? row.settledAt : row.submittedAt)}
                        </td>
                        <td className='border-b border-[#eeeeee] px-6'>
                          <TransactionLink signature={row.transactionId} />
                        </td>
                        <td className='border-b border-[#eeeeee] px-3 py-2'>
                          <StatusBadge row={row} cycle={cycle} />
                        </td>
                      </tr>
                    );
                  })}
                  {pageRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className='h-28 border-b border-[#eeeeee] px-6 text-center text-[14px] font-medium text-[#888888]'>
                        {activeTab === 'pending'
                          ? 'No requests from a completed cycle match these filters. Check Pending (All) for waiting subscriptions.'
                          : 'No settlements match the current filters.'}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <TablePagination page={page} pageCount={pageCount} pageSize={pageSize} totalRows={visibleRows.length} onPageChange={setPage} />
            {!isHistoryTab && settlementBatchLimitReached ? (
              <p className='m-0 px-3 pb-3 text-[11px] leading-5 text-[#777777]'>
                A settlement review supports up to {MAX_SETTLEMENT_BATCH_SIZE} investors. Clear this selection to prepare the next batch.
              </p>
            ) : null}
          </div>
        )}

        {!isHistoryTab ? (
          <div className='grid gap-2'>
            {!preparedBatchKeys.length ? (
              <Button
                type='button'
                onClick={prepareBatch}
                disabled={!selectedRows.length || !batchSelectionType || Boolean(proposalReadError)}
                className='h-14 w-full rounded-[10px] bg-[#ff5637] px-5 text-[16px] font-semibold text-white shadow-sm hover:bg-[#ed3d2d] disabled:cursor-not-allowed disabled:bg-[#eeeeee] disabled:text-[#aaaaaa]'
              >
                {selectedRows.length && batchSelectionType
                  ? `Add ${batchSelectionType} to batch`
                  : batchSelectionType
                    ? `Select ${batchSelectionType} to batch`
                    : 'Choose a batch type'}
              </Button>
            ) : null}
            {selectedRows.length ? (
              <div className='flex items-center justify-between gap-3 px-1 text-[12px] text-[#777777]'>
                <span>
                  {preparedBatchKeys.length
                    ? `${preparedRows.length} ${batchSelectionType ?? 'request'} added to batch`
                    : `${selectedRows.length} ${batchSelectionType ?? 'request'} selected`}
                </span>
                <button
                  type='button'
                  onClick={clearSelection}
                  className='inline-flex h-8 items-center gap-1 rounded-[8px] px-2 font-semibold text-[#777777] hover:bg-[#eeeeee]'
                >
                  <X size={14} aria-hidden='true' /> Clear selection
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {preparedRows.length ? (
        <BatchSettlementWorkflow
          key={`${getCuratorRpcUrl()}:${curator.contract.vaultPda}:${reopenedBatch?.snapshotId ?? 'new'}:${preparedRows.map(settlementRowKey).sort().join('|')}`}
          curator={curator}
          isSubmitting={isSubmitting}
          pendingRows={batchCandidateRows}
          queueError={proposalReadError}
          selectedRows={preparedRows}
          existingSnapshotId={reopenedBatch?.snapshotId}
          onChainConfirmed={() => revalidator.revalidate()}
        />
      ) : null}

      {reopenedSnapshotId && !reopenedBatch ? (
        <p role='status' className='m-0 rounded-[10px] border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-800'>
          {proposalReadError || 'This batch is unavailable or is not ready for minting. Refresh the queue to check its status.'}
        </p>
      ) : null}

      {readyToMintBatches.length ? (
        <section className='grid gap-3 rounded-[12px] border border-emerald-100 bg-white p-5'>
          <div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
            <div>
              <p className='m-0 text-[11px] font-black uppercase tracking-[0.1em] text-emerald-700'>Ready to continue</p>
              <h3 className='m-0 mt-1 text-[18px] font-semibold text-[#111111]'>Off-ramped subscription batches</h3>
            </div>
            <span className='inline-flex h-8 w-fit items-center rounded-full bg-emerald-50 px-3 text-[12px] font-semibold text-emerald-700'>
              {readyToMintBatches.length} batch{readyToMintBatches.length === 1 ? '' : 'es'}
            </span>
          </div>
          <div className='grid gap-2'>
            {readyToMintBatches.map((batch) => {
              const offrampedValue = batch.rows.reduce((sum, row) => sum + (atomicUiAmount(row.offrampedAmountRaw) || row.amountValue), 0);
              const mintedCount = batch.rows.filter((row) => row.status === 'Settled').length;
              return (
                <button
                  key={batch.snapshotId}
                  type='button'
                  onClick={() => openMintBatch(batch)}
                  className='flex w-full flex-col gap-3 rounded-[10px] border border-[#e3e3e3] bg-[#fbfbfb] p-4 text-left transition hover:border-[#ffb3a5] hover:shadow-sm sm:flex-row sm:items-center sm:justify-between'
                >
                  <span>
                    <strong className='block text-[14px] font-semibold text-[#111111]'>
                      {batch.rows.length} subscription{batch.rows.length === 1 ? '' : 's'} · {toAmount(offrampedValue, tokens.stablecoin)}
                    </strong>
                    <span className='mt-1 block text-[12px] text-[#777777]'>
                      Sealed snapshot {shortValue(batch.snapshotId)} · {mintedCount} of {batch.rows.length} minted
                    </span>
                  </span>
                  <span className='inline-flex h-9 shrink-0 items-center justify-center rounded-[8px] bg-[#171717] px-4 text-[12px] font-semibold text-white'>
                    {mintedCount === batch.rows.length ? 'Close batch' : mintedCount ? 'Resume minting' : 'Mint this batch'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <OfframpStatusPanel pendingRows={pendingOfframpRows} needsInfoRows={pendingExternalHandoffRows} stablecoinLabel={tokens.stablecoin} />

      <CuratorFooter />
    </section>
  );
}
