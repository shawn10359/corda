import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { PublicKey } from '@solana/web3.js';

import type { CuratorProposalState, QueueOrder } from '../../../app/types';
import { formatSettlementCutoff, getSettlementCycle, hasReachedSettlementCutoff, isInLatestSettlementWindow, type SettlementCycle } from './settlementCycle';

export interface SettlementRow {
  id: string;
  sequence: number;
  type: 'Redeem' | 'Subscribe';
  investor: string;
  proposalAccount?: string;
  proposalId?: number;
  amountRaw?: string;
  proposalAmountRaw?: string;
  nettedAmountRaw?: string;
  amountValue: number;
  amountLabel: string;
  navValue: number;
  nav: string;
  status: 'Pending' | 'Settled' | 'Off-ramped';
  proposalStatus?: string;
  submittedAt?: string;
  settledAt?: string;
  transactionId?: string;
  batchSnapshotId?: number | null;
  offrampedAmountRaw?: string | null;
  settledVtokensMintedRaw?: string | null;
  depositSnapshotAccount?: string | null;
  redemptionSnapshotAccount?: string | null;
  snapshotSealed?: boolean;
  snapshotSealedTimestamp?: string | null;
  snapshotExists?: boolean;
  snapshotFinalizedTimestamp?: string | null;
}

export interface SubscriptionMintBatch {
  snapshotId: string;
  rows: SettlementRow[];
}

export function subscriptionMintBatches(rows: SettlementRow[]): SubscriptionMintBatch[] {
  const grouped = new Map<string, SettlementRow[]>();
  for (const row of rows) {
    if (row.type !== 'Subscribe' || row.batchSnapshotId == null || !row.proposalAccount) continue;
    const id = String(row.batchSnapshotId);
    const batch = grouped.get(id) ?? [];
    batch.push(row);
    grouped.set(id, batch);
  }
  // Keep settled members: a partially minted batch must survive a reload.
  return Array.from(grouped, ([snapshotId, members]) => ({ snapshotId, rows: members })).filter((batch) =>
    batch.rows.every((row) => row.status === 'Off-ramped' || row.status === 'Settled')
  );
}

// A redemption batch stays reachable from its snapshot id for as long as the
// snapshot is open, including after some investors were paid, so a reload or
// wallet switch never strands it.
export function redemptionBatches(rows: SettlementRow[]): SubscriptionMintBatch[] {
  const grouped = new Map<string, SettlementRow[]>();
  for (const row of rows) {
    if (row.type !== 'Redeem' || row.batchSnapshotId == null || !row.proposalAccount) continue;
    if (row.status !== 'Pending' && row.status !== 'Settled') continue;
    const id = String(row.batchSnapshotId);
    grouped.set(id, [...(grouped.get(id) ?? []), row]);
  }
  return Array.from(grouped, ([snapshotId, members]) => ({ snapshotId, rows: members })).filter(mintBatchCanContinue);
}

export function mintBatchIsClosed(rows: SettlementRow[]): boolean {
  return rows.some((row) => row.snapshotExists === false || Boolean(row.snapshotFinalizedTimestamp));
}

export function mintBatchCanContinue(batch: SubscriptionMintBatch): boolean {
  // Mint completion is not batch closure. Keep the close action available
  // until RPC or the indexer confirms that the snapshot was closed.
  return batch.rows.length > 0 && !mintBatchIsClosed(batch.rows);
}

export function investorMintAllocations(rows: SettlementRow[], inputs: Record<string, string>, confirmedKeys: ReadonlySet<string>) {
  return rows.map((row) => {
    const key = settlementRowKey(row);
    const settled = row.status === 'Settled' || confirmedKeys.has(key);
    const raw =
      row.status === 'Settled'
        ? (row.settledVtokensMintedRaw ?? (confirmedKeys.has(key) ? decimalToAtomic(inputs[key] ?? '') : ''))
        : decimalToAtomic(inputs[key] ?? '');
    return { key, row, raw, settled, valid: settled || (isValidU64String(raw) && rawBigInt(raw) > 0n) };
  });
}

export type SettlementTypeFilter = 'all' | SettlementRow['type'];
export type SettlementTab = 'pending' | 'pending-all' | 'history';
export type SettlementSortKey = 'proposal' | 'type' | 'amount' | 'nav' | 'submitted' | 'status';
export type SettlementSortState = { key: SettlementSortKey; desc: boolean } | null;

export const rawScale = 1_000_000n;
// Keep the review queue bounded while the curator settles each investor with
// the existing single-investment transaction.
export const MAX_SETTLEMENT_BATCH_SIZE = 8;
const amountFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});
const navFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 4,
  maximumFractionDigits: 6,
});

export function isValidPublicKey(value: string) {
  try {
    new PublicKey(value.trim());
    return true;
  } catch {
    return false;
  }
}

export function isValidU64String(value: string) {
  try {
    const parsed = BigInt(value.trim());
    return parsed >= 0n && parsed <= 18_446_744_073_709_551_615n;
  } catch {
    return false;
  }
}

export function atomicUiAmount(value?: string | null) {
  if (!value) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

export function rawBigInt(value?: string | null) {
  try {
    const parsed = BigInt(value || '0');
    return parsed >= 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

export function remainingRaw(value?: string | null, netted?: string | null) {
  const amount = rawBigInt(value);
  const matched = rawBigInt(netted);
  return amount > matched ? amount - matched : 0n;
}

function normalizedSettlementStatus(value?: string | null) {
  return value
    ?.trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function settlementStatusFromRaw(value?: string | null): SettlementRow['status'] {
  const normalized = normalizedSettlementStatus(value);
  if (normalized === 'SETTLED') return 'Settled';
  if (normalized === 'OFFRAMPED' || normalized === 'OFF_RAMPED' || normalized === 'ACCEPTED') return 'Off-ramped';
  return 'Pending';
}

export function isAllPendingSettlementRow(row: SettlementRow) {
  const proposalStatus = normalizedSettlementStatus(row.proposalStatus);
  return row.status === 'Pending' && (proposalStatus === undefined || proposalStatus === 'PENDING');
}

export function isPendingSettlementRow(row: SettlementRow) {
  return (
    isAllPendingSettlementRow(row) &&
    // A pending proposal with snapshot membership is already in a batch. Keep
    // it in the full proposal feed for downstream operations, but never show
    // it as a new SPC request that can be selected again.
    row.batchSnapshotId == null &&
    !row.depositSnapshotAccount &&
    !row.redemptionSnapshotAccount
  );
}

export function isHistorySettlementRow(row: SettlementRow) {
  return row.status === 'Settled' || row.status === 'Off-ramped';
}

export function isSettlementTabRow(row: SettlementRow, tab: SettlementTab, cycle: SettlementCycle) {
  if (tab === 'history') return isHistorySettlementRow(row);
  if (tab === 'pending-all') return isAllPendingSettlementRow(row);
  return isPendingSettlementRow(row) && isInLatestSettlementWindow(row.submittedAt, cycle);
}

export function settlementReadiness(row: SettlementRow, cycle: SettlementCycle) {
  if (row.type !== 'Subscribe' || !isAllPendingSettlementRow(row)) return { label: row.status, detail: '' };
  const submitted = Date.parse(row.submittedAt ?? '');
  if (!Number.isFinite(submitted)) return { label: 'Waiting', detail: 'Submission time unavailable' };
  if (!hasReachedSettlementCutoff(row.submittedAt, cycle)) {
    return { label: 'Waiting', detail: `Cutoff: ${formatSettlementCutoff(getSettlementCycle(submitted, cycle.intervalMinutes).nextCutoff)}` };
  }
  if (!isPendingSettlementRow(row)) {
    return { label: 'In batch', detail: row.snapshotSealed || row.snapshotSealedTimestamp ? 'Continue in off-ramp' : 'Waiting for batch to seal' };
  }
  if (!isInLatestSettlementWindow(row.submittedAt, cycle)) {
    return { label: 'Past window', detail: 'Outside current Pending window' };
  }
  if (!isCleanBatchRow(row)) return { label: 'Waiting', detail: 'Requires settlement review' };
  return { label: 'Ready to approve', detail: 'Cutoff reached' };
}

export function isCleanBatchRow(row: SettlementRow) {
  return isPendingSettlementRow(row) && Boolean(row.proposalAccount) && rawBigInt(row.nettedAmountRaw) === 0n;
}

export function isCurrentBatchRow(row: SettlementRow) {
  return (
    Boolean(row.proposalAccount) &&
    rawBigInt(row.nettedAmountRaw) === 0n &&
    (isCleanBatchRow(row) || Boolean(row.depositSnapshotAccount || row.redemptionSnapshotAccount))
  );
}

export function formatRawAmount(value: bigint) {
  const whole = value / rawScale;
  const fraction = (value % rawScale).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function formatRawAmountWithUnit(value: bigint, unit: string) {
  return `${amountFormatter.format(Number(value) / Number(rawScale))} ${unit}`;
}

export function decimalToAtomic(value: string) {
  const normalized = value.trim().replace(/,/g, '');
  if (!/^\d+(?:\.\d{0,6})?$/.test(normalized)) return '';
  const [whole, fraction = ''] = normalized.split('.');
  try {
    return (BigInt(whole) * rawScale + BigInt(fraction.padEnd(6, '0'))).toString();
  } catch {
    return '';
  }
}

export function toAmount(value: number, unit: string) {
  return `${amountFormatter.format(Number.isFinite(value) ? value : 0)} ${unit}`;
}

export function toSignedAmount(value: number, unit: string) {
  if (!Number.isFinite(value)) return 'Unavailable';
  const prefix = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${prefix}${amountFormatter.format(Math.abs(value))} ${unit}`;
}

function formatNavRaw(value?: string | null) {
  if (!value) return '—';
  const parsed = atomicUiAmount(value);
  return parsed > 0 ? navFormatter.format(parsed) : '—';
}

export function shortValue(value: string) {
  if (value.length <= 18) return value;
  return `${value.slice(0, 6)}...${value.slice(-6)}`;
}

export function settlementOfframpValue(row: Pick<SettlementRow, 'amountValue' | 'offrampedAmountRaw' | 'proposalAmountRaw' | 'nettedAmountRaw'>) {
  const recordedAmount = rawBigInt(row.offrampedAmountRaw);
  const remainingAmount = remainingRaw(row.proposalAmountRaw, row.nettedAmountRaw);
  return atomicUiAmount((recordedAmount > 0n ? recordedAmount : remainingAmount).toString()) || row.amountValue;
}

export function settlementSubmittedLabel(value?: string) {
  if (!value) return 'Indexed';
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(timestamp);
}

function settlementTypeFromProposal(proposal: CuratorProposalState): SettlementRow['type'] {
  return proposal.proposalType === 'REDEMPTION' ? 'Redeem' : 'Subscribe';
}

function proposalAmountRaw(proposal: CuratorProposalState) {
  return proposal.proposalType === 'DEPOSIT' ? (proposal.depositUsdcAmountRaw ?? undefined) : (proposal.redemptionExpectedUsdcRaw ?? undefined);
}

function proposalSettlementTimestamp(proposal: CuratorProposalState) {
  return proposal.onChainSettlementTimestamp ?? proposal.indexerSettledAt ?? undefined;
}

function proposalOfframpedTimestamp(proposal: CuratorProposalState) {
  return proposal.onChainOfframpedTimestamp ?? proposal.indexerOfframpedAt ?? undefined;
}

function proposalTransactionId(proposal: CuratorProposalState, status: SettlementRow['status']) {
  if (status === 'Settled') {
    return proposal.settledSignature ?? proposal.usdcTxSignature ?? proposal.offrampedSignature ?? proposal.createdSignature ?? undefined;
  }
  return proposal.offrampedSignature ?? proposal.createdSignature ?? proposal.usdcTxSignature ?? undefined;
}

export function settlementRowsFromProposals(proposals: CuratorProposalState[], stablecoinLabel: string): SettlementRow[] {
  return proposals
    .filter((proposal) => ['SETTLED', 'PENDING', 'OFFRAMPED', 'OFF_RAMPED', 'ACCEPTED'].includes(normalizedSettlementStatus(proposal.status) ?? ''))
    .map((proposal, index) => {
      const proposalStatus = normalizedSettlementStatus(proposal.status);
      const status = settlementStatusFromRaw(proposalStatus);
      const type = settlementTypeFromProposal(proposal);
      const amountRaw = proposalAmountRaw(proposal);
      const amountValue = atomicUiAmount(amountRaw);
      const submittedAt = proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt ?? undefined;
      const settledAt =
        status === 'Settled' ? proposalSettlementTimestamp(proposal) : status === 'Off-ramped' ? proposalOfframpedTimestamp(proposal) : undefined;
      return {
        id: proposal.investor || proposal.proposalAccount || proposal.id,
        sequence: index,
        type,
        investor: proposal.investor || 'Unknown investor',
        proposalAccount: proposal.proposalAccount,
        proposalId: proposal.proposalId,
        amountRaw,
        proposalAmountRaw: type === 'Subscribe' ? (proposal.depositUsdcAmountRaw ?? undefined) : (proposal.redemptionVtokenAmountRaw ?? undefined),
        nettedAmountRaw: type === 'Subscribe' ? proposal.nettedUsdcRaw : proposal.matchedUsdcRaw,
        amountValue,
        amountLabel: toAmount(amountValue, stablecoinLabel),
        navValue: atomicUiAmount(proposal.settledVtokenPriceRaw),
        nav: status === 'Settled' ? formatNavRaw(proposal.settledVtokenPriceRaw) : '—',
        status,
        proposalStatus: proposalStatus === 'OFF_RAMPED' ? 'OFFRAMPED' : proposalStatus,
        submittedAt,
        settledAt,
        transactionId: proposalTransactionId(proposal, status),
        batchSnapshotId: proposal.batchSnapshotId,
        offrampedAmountRaw: proposal.offrampedUsdcRaw,
        settledVtokensMintedRaw: proposal.settledVtokensMintedRaw,
        depositSnapshotAccount: proposal.proposalType === 'DEPOSIT' ? proposal.batchSnapshotAccount : null,
        redemptionSnapshotAccount: proposal.proposalType === 'REDEMPTION' ? proposal.batchSnapshotAccount : null,
        snapshotSealed: proposal.snapshotSealed,
        snapshotSealedTimestamp: proposal.snapshotSealedTimestamp,
        snapshotExists: proposal.snapshotExists,
        snapshotFinalizedTimestamp: proposal.snapshotFinalizedTimestamp,
      };
    });
}

export function settlementRowsFromOrders(orders: QueueOrder[], stablecoinLabel: string): SettlementRow[] {
  return orders.map((order, index) => {
    const status = settlementStatusFromRaw(order.statusRaw ?? order.status);
    const proposalStatus = normalizedSettlementStatus(order.statusRaw);
    const type = order.proposalType === 'REDEMPTION' || order.id.toUpperCase().startsWith('RED') ? 'Redeem' : 'Subscribe';
    const amountRaw = order.expectedUsdcRaw || order.amountRaw;
    const amountValue = order.amount || atomicUiAmount(amountRaw);
    return {
      id: order.investor,
      sequence: index,
      type,
      investor: order.investor,
      proposalAccount: order.proposalAccount,
      proposalId: order.proposalId,
      amountRaw,
      proposalAmountRaw: amountRaw,
      nettedAmountRaw: order.matchedUsdcRaw,
      batchSnapshotId: order.batchSnapshotId,
      depositSnapshotAccount: type === 'Subscribe' ? order.batchSnapshotAccount : null,
      redemptionSnapshotAccount: type === 'Redeem' ? order.batchSnapshotAccount : null,
      offrampedAmountRaw: status === 'Off-ramped' ? amountRaw : null,
      amountValue,
      amountLabel: toAmount(amountValue, stablecoinLabel),
      navValue: 0,
      nav: '—',
      status,
      proposalStatus: proposalStatus === 'OFF_RAMPED' ? 'OFFRAMPED' : proposalStatus,
      submittedAt: order.submittedAt,
      settledAt: status === 'Settled' || status === 'Off-ramped' ? order.submittedAt : undefined,
      transactionId: order.transactionId,
      snapshotSealed: undefined,
      snapshotSealedTimestamp: null,
    };
  });
}

export function settlementRowKey(row: Pick<SettlementRow, 'proposalAccount' | 'type' | 'id' | 'proposalId' | 'sequence'>) {
  return (row.proposalAccount || `${row.type}:${row.id}:${row.proposalId ?? row.sequence}`).toLowerCase();
}

export function deriveInvestorTokenAccount(owner: string, mint?: string) {
  if (!owner || !mint || !isValidPublicKey(owner) || !isValidPublicKey(mint)) return '';
  try {
    // Derived here rather than with findAssociatedTokenPda, which is async, because render calls it.
    const [account] = PublicKey.findProgramAddressSync(
      [new PublicKey(owner).toBuffer(), new PublicKey(TOKEN_PROGRAM_ADDRESS).toBuffer(), new PublicKey(mint).toBuffer()],
      new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ADDRESS)
    );
    return account.toBase58();
  } catch {
    return '';
  }
}

export function compareSettlementRows(left: SettlementRow, right: SettlementRow, key: SettlementSortKey) {
  if (key === 'proposal')
    return (left.proposalAccount || left.id).localeCompare(right.proposalAccount || right.id, undefined, { numeric: true, sensitivity: 'base' });
  if (key === 'type') return left.type.localeCompare(right.type) || left.sequence - right.sequence;
  if (key === 'amount') return left.amountValue - right.amountValue;
  if (key === 'nav') return left.navValue - right.navValue;
  if (key === 'status') return left.status.localeCompare(right.status) || left.sequence - right.sequence;
  const leftTime = Date.parse(left.submittedAt ?? left.settledAt ?? '');
  const rightTime = Date.parse(right.submittedAt ?? right.settledAt ?? '');
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime)) return leftTime - rightTime;
  return left.sequence - right.sequence;
}

export function getNextSettlementSort(current: SettlementSortState, key: SettlementSortKey): SettlementSortState {
  if (current?.key !== key) return { key, desc: false };
  if (!current.desc) return { key, desc: true };
  return null;
}
