import { describe, expect, it } from 'vitest';
import type { CuratorProposalState } from '../src/app/types';
import {
  decimalToAtomic,
  formatRawAmount,
  isCleanBatchRow,
  isCurrentBatchRow,
  isHistorySettlementRow,
  isPendingSettlementRow,
  isValidU64String,
  remainingRaw,
  settlementOfframpValue,
  settlementRowKey,
  settlementRowsFromOrders,
  settlementRowsFromProposals,
  subscriptionMintBatches,
  redemptionBatches,
  mintBatchCanContinue,
  mintBatchIsClosed,
  investorMintAllocations,
} from '../src/curator/components/settlement/settlementModel';

function proposal(overrides: Partial<CuratorProposalState> = {}): CuratorProposalState {
  return {
    id: 'request-1',
    proposalAccount: 'proposal-1',
    proposalId: 1,
    vault: 'vault',
    investor: 'investor',
    proposalType: 'DEPOSIT',
    status: 'PENDING',
    batchSnapshotId: null,
    batchSnapshotAccount: null,
    depositUsdcAmountRaw: '125000000',
    redemptionVtokenAmountRaw: null,
    redemptionExpectedUsdcRaw: null,
    nettedUsdcRaw: '0',
    matchedUsdcRaw: '0',
    onChainCreatedTimestamp: null,
    onChainOfframpedTimestamp: null,
    onChainSettlementTimestamp: null,
    onChainCancelledTimestamp: null,
    indexerCreatedAt: null,
    indexerSettledAt: null,
    indexerUpdatedAt: null,
    ...overrides,
  };
}

describe('subscription lifecycle in the settlement queue', () => {
  it('allows a pending individual request into a new batch', () => {
    const [row] = settlementRowsFromProposals([proposal()], 'USDC');
    expect(row.type).toBe('Subscribe');
    expect(row.amountValue).toBe(125);
    expect(isCleanBatchRow(row)).toBe(true);
    expect(isHistorySettlementRow(row)).toBe(false);
  });

  it('labels the amount with the stablecoin symbol the caller supplies', () => {
    const [row] = settlementRowsFromProposals([proposal()], 'pUSD');
    expect(row.amountLabel).toBe('$125.00 pUSD');
  });

  it('keeps a batched request out of the new-request queue while retaining it in its workflow', () => {
    const [row] = settlementRowsFromProposals(
      [
        proposal({
          batchSnapshotAccount: 'snapshot',
          batchSnapshotId: 7,
          snapshotSealed: true,
        }),
      ],
      'USDC'
    );
    expect(isPendingSettlementRow(row)).toBe(false);
    expect(isCleanBatchRow(row)).toBe(false);
    expect(isCurrentBatchRow(row)).toBe(true);
    expect(row.batchSnapshotId).toBe(7);
  });

  it.each(['OFFRAMPED', 'OFF_RAMPED', 'Off-ramped', 'ACCEPTED'])('retains the transfer evidence for %s requests awaiting mint', (status) => {
    const [row] = settlementRowsFromProposals(
      [
        proposal({
          status,
          batchSnapshotId: 7,
          batchSnapshotAccount: 'snapshot',
          offrampedUsdcRaw: '120000000',
          offrampedSignature: 'transfer-signature',
        }),
      ],
      'USDC'
    );
    expect(row.status).toBe('Off-ramped');
    expect(isPendingSettlementRow(row)).toBe(false);
    expect(isHistorySettlementRow(row)).toBe(true);
    expect(settlementOfframpValue(row)).toBe(120);
    expect(row.transactionId).toBe('transfer-signature');
  });

  it('uses mint confirmation evidence once the subscription is settled', () => {
    const [row] = settlementRowsFromProposals(
      [
        proposal({
          status: 'SETTLED',
          batchSnapshotId: 7,
          batchSnapshotAccount: 'snapshot',
          settledSignature: 'mint-signature',
          offrampedSignature: 'transfer-signature',
          onChainSettlementTimestamp: '2026-09-10T10:00:00Z',
          indexerSettledAt: '2026-09-10T10:01:00Z',
          settledVtokenPriceRaw: '1250000',
        }),
      ],
      'USDC'
    );
    expect(row.status).toBe('Settled');
    expect(isPendingSettlementRow(row)).toBe(false);
    expect(row.transactionId).toBe('mint-signature');
    expect(row.settledAt).toBe('2026-09-10T10:00:00Z');
    expect(row.navValue).toBe(1.25);
  });

  it('excludes cancelled and rejected proposals from settlement', () => {
    expect(settlementRowsFromProposals([proposal({ status: 'CANCELLED' }), proposal({ status: 'REJECTED' })], 'USDC')).toEqual([]);
  });

  it('preserves selection identity when the proposal feed is reordered', () => {
    const requests = [proposal(), proposal({ proposalAccount: 'proposal-2', proposalId: 2 })];
    const before = settlementRowsFromProposals(requests, 'USDC');
    const after = settlementRowsFromProposals([...requests].reverse(), 'USDC');
    expect(settlementRowKey(before[0])).toBe(settlementRowKey(after[1]));
  });

  it('retains subscription and redemption types in the queue fallback', () => {
    const rows = settlementRowsFromOrders(
      [
        { id: 'SUB-1', investor: 'subscriber', amount: 125, status: 'Pending', risk: 'Low' },
        { id: 'RED-1', investor: 'redeemer', amount: 50, status: 'Settled', risk: 'Low' },
      ],
      'USDC'
    );
    expect(rows.map((row) => row.type)).toEqual(['Subscribe', 'Redeem']);
    expect(isPendingSettlementRow(rows[0])).toBe(true);
    expect(isHistorySettlementRow(rows[1])).toBe(true);
  });
});

describe('resuming subscription mints after a page reload', () => {
  function batchRows(statuses: string[], overrides: Partial<CuratorProposalState> = {}) {
    return settlementRowsFromProposals(
      statuses.map((status, index) =>
        proposal({
          proposalAccount: `proposal-${index}`,
          proposalId: index,
          status,
          batchSnapshotId: 7,
          batchSnapshotAccount: 'snapshot',
          snapshotExists: true,
          ...overrides,
        })
      ),
      'USDC'
    );
  }

  it('keeps a partially minted batch available and restores completed rows from proposal state', () => {
    const rows = batchRows(['SETTLED', 'OFFRAMPED']);
    const [batch] = subscriptionMintBatches(rows);
    expect(batch.rows).toHaveLength(2);
    expect(mintBatchCanContinue(batch)).toBe(true);
    const allocations = investorMintAllocations(rows, { 'proposal-1': '12.5' }, new Set());
    expect(allocations.map(({ settled }) => settled)).toEqual([true, false]);
    expect(allocations.every(({ valid }) => valid)).toBe(true);
    expect(allocations[1].raw).toBe('12500000');
  });

  it('keeps an all-minted batch available for closure without requiring old mint inputs', () => {
    const rows = batchRows(['SETTLED', 'SETTLED']);
    expect(investorMintAllocations(rows, {}, new Set()).every(({ settled, valid }) => settled && valid)).toBe(true);
    expect(mintBatchIsClosed(rows)).toBe(false);
    expect(mintBatchCanContinue(subscriptionMintBatches(rows)[0])).toBe(true);
  });

  it.each([{ snapshotExists: false }, { snapshotFinalizedTimestamp: '2026-09-10T10:00:00Z' }])(
    'removes a closed batch from actionable work using %j',
    (closure) => {
      const rows = batchRows(['SETTLED', 'SETTLED'], closure);
      expect(mintBatchIsClosed(rows)).toBe(true);
      expect(mintBatchCanContinue(subscriptionMintBatches(rows)[0])).toBe(false);
    }
  );

  it('does not mistake unavailable snapshot metadata for confirmed closure', () => {
    const rows = batchRows(['SETTLED'], { snapshotExists: undefined });
    expect(mintBatchIsClosed(rows)).toBe(false);
    expect(mintBatchCanContinue(subscriptionMintBatches(rows)[0])).toBe(true);
  });

  it('uses the recorded mint amount instead of a stale draft', () => {
    const rows = batchRows(['SETTLED'], { settledVtokensMintedRaw: '12500000' });
    const [allocation] = investorMintAllocations(rows, { 'proposal-0': '999' }, new Set());
    expect(allocation.raw).toBe('12500000');
    expect(allocation.settled).toBe(true);
  });

  it('does not invent a minted amount while the indexer is catching up', () => {
    const rows = batchRows(['SETTLED']);
    const [allocation] = investorMintAllocations(rows, { 'proposal-0': '999' }, new Set());
    expect(allocation.raw).toBe('');
    expect(allocation.settled).toBe(true);
    expect(allocation.valid).toBe(true);
  });

  it('preserves a confirmation received in this session before loader revalidation', () => {
    const [allocation] = investorMintAllocations(batchRows(['OFFRAMPED']), { 'proposal-0': '12.5' }, new Set(['proposal-0']));
    expect(allocation.settled).toBe(true);
    expect(allocation.raw).toBe('12500000');
  });

  it('never treats a saved draft as a confirmed mint', () => {
    const [allocation] = investorMintAllocations(batchRows(['OFFRAMPED']), { 'proposal-0': '12.5' }, new Set());
    expect(allocation.valid).toBe(true);
    expect(allocation.settled).toBe(false);
  });

  it('does not skip outstanding transfers when reopening a batch', () => {
    expect(subscriptionMintBatches(batchRows(['PENDING', 'OFFRAMPED']))).toEqual([]);
  });
});

describe('settlement amounts', () => {
  it('converts six-decimal mint input exactly, including values above Number precision', () => {
    expect(decimalToAtomic('1,234.000001')).toBe('1234000001');
    const maximum = '18446744073709.551615';
    expect(decimalToAtomic(maximum)).toBe('18446744073709551615');
    expect(formatRawAmount(BigInt(decimalToAtomic(maximum)))).toBe(maximum);
    expect(isValidU64String(decimalToAtomic(maximum))).toBe(true);
    expect(isValidU64String('18446744073709551616')).toBe(false);
  });

  it.each(['-1', '1e3', '0.0000001', '', 'invalid'])('rejects unsupported mint input %j without rounding it', (input) => {
    expect(decimalToAtomic(input)).toBe('');
  });

  it('retains the existing remaining-balance calculation and clamps overmatched amounts', () => {
    expect(remainingRaw('125000000', '25000000')).toBe(100000000n);
    expect(remainingRaw('125000000', '150000000')).toBe(0n);
    const [row] = settlementRowsFromProposals([proposal({ nettedUsdcRaw: '25000000' })], 'USDC');
    expect(isCleanBatchRow(row)).toBe(false);
    expect(settlementOfframpValue(row)).toBe(100);
  });
});

describe('redemption batch recovery', () => {
  const redemption = (overrides: Partial<CuratorProposalState> = {}) =>
    proposal({
      proposalType: 'REDEMPTION',
      redemptionVtokenAmountRaw: '500000000',
      depositUsdcAmountRaw: null,
      batchSnapshotId: 9,
      batchSnapshotAccount: 'snapshot-9',
      ...overrides,
    });

  it('keeps a snapshotted pending redemption reachable by its snapshot id', () => {
    const rows = settlementRowsFromProposals([redemption()], 'USDC');
    expect(isPendingSettlementRow(rows[0])).toBe(false);
    expect(redemptionBatches(rows).map((batch) => batch.snapshotId)).toEqual(['9']);
  });

  it('keeps a partly paid batch and drops a closed one', () => {
    const open = settlementRowsFromProposals([redemption({ proposalAccount: 'a' }), redemption({ proposalAccount: 'b', status: 'SETTLED' })], 'USDC');
    expect(redemptionBatches(open)).toHaveLength(1);
    const closed = settlementRowsFromProposals([redemption({ snapshotExists: false })], 'USDC');
    expect(redemptionBatches(closed)).toHaveLength(0);
  });

  it('ignores subscriptions and unbatched redemptions', () => {
    const rows = settlementRowsFromProposals(
      [proposal({ batchSnapshotId: 3, status: 'OFFRAMPED' }), redemption({ batchSnapshotId: null, batchSnapshotAccount: null })],
      'USDC'
    );
    expect(redemptionBatches(rows)).toHaveLength(0);
  });
});
