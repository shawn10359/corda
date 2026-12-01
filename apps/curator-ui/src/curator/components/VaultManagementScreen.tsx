import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Pause, Play, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router';
import { PublicKey } from '@solana/web3.js';

import type { CuratorProposalState, CuratorState } from '../../app/types';
import { tokenLabels } from '../../app/tokenLabels';
import { getCuratorRpcUrl, isLocalSolanaRpc } from '../../chain/contracts/runtime';
import {
  createDemoOfframpHandoff,
  DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT,
  readDemoOfframpHandoffs,
  writeDemoOfframpHandoffs,
  type DemoOfframpHandoffs,
} from '../../app/productData';
import ContractSimulationCard from './ContractSimulationCard';
import CuratorFooter from './CuratorFooter';
import { OperationActionCard } from './OperationActionCard';
import TransactionReviewSummary from './TransactionReviewSummary';
import { OperationReviewModal } from './OperationReviewModal';
import { EmergencyEventHistory, VaultAccessControls } from './VaultSecuritySections';
import SettlementCycleIndicator from './settlement/SettlementCycleIndicator';
import { hasReachedSettlementCutoff, type SettlementCycle } from './settlement/settlementCycle';
import { useSettlementCycle } from './settlement/useSettlementCycle';

type ReviewTarget = 'liquidity' | 'emergency';

const USDC_SCALE = 1_000_000n;
const MAX_OFFRAMP_BATCH_SIZE = 8;

interface OfframpCandidate {
  proposal: CuratorProposalState;
  remainingRaw: bigint;
}

interface OfframpBatch {
  key: string;
  snapshotId: number | null;
  snapshotAccount: string;
  candidates: OfframpCandidate[];
  totalRaw: bigint;
}

function isValidManagementPublicKey(value: string) {
  try {
    new PublicKey(value.trim());
    return true;
  } catch {
    return false;
  }
}

function atomicAmount(value?: string | null) {
  if (!value) return 0n;
  try {
    const parsed = BigInt(value);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

function hasOfframpRecord(proposal: CuratorProposalState) {
  if (proposal.proposalType !== 'DEPOSIT') return false;
  const status = proposal.status
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return Boolean(
    status === 'OFFRAMPED' ||
    status === 'OFF_RAMPED' ||
    status === 'ACCEPTED' ||
    atomicAmount(proposal.offrampedUsdcRaw) > 0n ||
    proposal.offrampedSignature ||
    proposal.onChainOfframpedTimestamp ||
    proposal.indexerOfframpedAt
  );
}

function remainingOfframpAmount(proposal: CuratorProposalState, cycle: SettlementCycle) {
  if (proposal.proposalType !== 'DEPOSIT' || proposal.status.toUpperCase() !== 'PENDING') return 0n;
  if (!hasReachedSettlementCutoff(proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt, cycle)) return 0n;
  // Off-ramp is the post-snapshot treasury step. A request is not eligible
  // merely because it has a snapshot id; the request set must be sealed first.
  if (!proposal.batchSnapshotAccount || !(proposal.snapshotSealed === true || proposal.snapshotSealedTimestamp)) return 0n;
  const depositAmount = atomicAmount(proposal.depositUsdcAmountRaw);
  const nettedAmount = atomicAmount(proposal.nettedUsdcRaw);
  return depositAmount > nettedAmount ? depositAmount - nettedAmount : 0n;
}

function formatAtomicAmount(value: bigint, unit: string) {
  const whole = (value / USDC_SCALE).toLocaleString('en-US');
  const fraction = (value % USDC_SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''} ${unit}`;
}

function shortManagementAddress(value: string) {
  if (!value) return 'Not configured';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function offrampBatchKey(proposal: CuratorProposalState) {
  return proposal.batchSnapshotAccount ?? `snapshot-${proposal.batchSnapshotId ?? 'unknown'}`;
}

function OfframpKickoff({ curator, isSubmitting }: { curator: CuratorState; isSubmitting: boolean }) {
  const [selectedProposalAccounts, setSelectedProposalAccounts] = useState<string[]>([]);
  const [confirmedSelectionKey, setConfirmedSelectionKey] = useState('');
  const [completedTransferAccounts, setCompletedTransferAccounts] = useState<string[]>([]);
  const [submittedTransferAccounts, setSubmittedTransferAccounts] = useState<string[]>([]);
  const localDemo = isLocalSolanaRpc(getCuratorRpcUrl());
  const [handoffs, setHandoffs] = useState<DemoOfframpHandoffs>(() => (localDemo ? readDemoOfframpHandoffs() : {}));
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [transactionBusy, setTransactionBusy] = useState(false);
  const { now, cycle } = useSettlementCycle();
  const liveConfig = curator.contract.vaultConfig;
  const tokens = tokenLabels(liveConfig);
  const destination = liveConfig?.offboardDestination ?? '';

  useEffect(() => {
    if (!localDemo) return undefined;
    const syncHandoffs = () => setHandoffs(readDemoOfframpHandoffs());
    window.addEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
    return () => window.removeEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
  }, [localDemo]);

  const candidates = useMemo<OfframpCandidate[]>(
    () =>
      (curator.proposals?.items ?? [])
        .flatMap((proposal) => {
          const isCurrentReview = confirmationOpen && selectedProposalAccounts.includes(proposal.proposalAccount);
          if (
            hasOfframpRecord(proposal) ||
            (submittedTransferAccounts.includes(proposal.proposalAccount) && !isCurrentReview) ||
            (localDemo && handoffs[proposal.proposalAccount] && !isCurrentReview)
          )
            return [];
          const remainingRaw = remainingOfframpAmount(proposal, cycle);
          if (!remainingRaw || !isValidManagementPublicKey(proposal.proposalAccount)) return [];
          return [{ proposal, remainingRaw }];
        })
        .sort((left, right) => left.proposal.proposalId - right.proposal.proposalId),
    [confirmationOpen, curator.proposals?.items, cycle, handoffs, localDemo, selectedProposalAccounts, submittedTransferAccounts]
  );
  const selectedCandidates = useMemo(
    () => candidates.filter(({ proposal }) => selectedProposalAccounts.includes(proposal.proposalAccount)),
    [candidates, selectedProposalAccounts]
  );
  const availableRaw = useMemo(() => candidates.reduce((total, candidate) => total + candidate.remainingRaw, 0n), [candidates]);
  const selectedRaw = useMemo(() => selectedCandidates.reduce((total, candidate) => total + candidate.remainingRaw, 0n), [selectedCandidates]);
  const batches = useMemo<OfframpBatch[]>(() => {
    const byKey = new Map<string, OfframpBatch>();
    candidates.forEach((candidate) => {
      const { proposal, remainingRaw } = candidate;
      const key = offrampBatchKey(proposal);
      const existing = byKey.get(key);
      if (existing) {
        existing.candidates.push(candidate);
        existing.totalRaw += remainingRaw;
        return;
      }
      byKey.set(key, {
        key,
        snapshotId: proposal.batchSnapshotId,
        snapshotAccount: proposal.batchSnapshotAccount ?? '',
        candidates: [candidate],
        totalRaw: remainingRaw,
      });
    });
    return [...byKey.values()]
      .map((batch) => ({
        ...batch,
        candidates: [...batch.candidates].sort((left, right) => left.proposal.proposalId - right.proposal.proposalId),
      }))
      .sort((left, right) => (left.snapshotId ?? 0) - (right.snapshotId ?? 0));
  }, [candidates]);
  const selectedBatchKeys = useMemo(() => new Set(selectedCandidates.map(({ proposal }) => offrampBatchKey(proposal))), [selectedCandidates]);
  const selectedBatchCount = selectedBatchKeys.size;
  const destinationReady = isValidManagementPublicKey(destination);
  const selectionKey = useMemo(
    () =>
      `${destination}:${selectedCandidates
        .map(({ proposal, remainingRaw }) => `${proposal.proposalAccount}:${remainingRaw.toString()}`)
        .sort()
        .join('|')}`,
    [destination, selectedCandidates]
  );
  const proposalFeedError = curator.proposals?.loaded === false ? curator.proposals.error || 'Proposal data is unavailable.' : undefined;
  const kickoffReady = !proposalFeedError && destinationReady && selectedCandidates.length > 0 && selectedRaw > 0n;
  const confirmationReady = kickoffReady && confirmedSelectionKey === selectionKey;
  const pendingSubscriptions = (curator.proposals?.items ?? []).filter(
    (proposal) =>
      proposal.proposalType === 'DEPOSIT' &&
      proposal.status.toUpperCase() === 'PENDING' &&
      !hasOfframpRecord(proposal) &&
      !submittedTransferAccounts.includes(proposal.proposalAccount)
  );
  const waitingSubscriptions = pendingSubscriptions.filter((proposal) => {
    const submittedAt = proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt;
    return Number.isFinite(Date.parse(submittedAt ?? '')) && !hasReachedSettlementCutoff(submittedAt, cycle);
  });
  const cutoffReachedCount = pendingSubscriptions.filter((proposal) =>
    hasReachedSettlementCutoff(proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt, cycle)
  ).length;
  const settlementHref = `/curator/settlements?handoff=${encodeURIComponent(selectedCandidates.map(({ proposal }) => proposal.proposalAccount).join(','))}`;
  const transferOperation = selectedCandidates.length > 1 ? 'transfer-to-tokenizer-batch' : 'transfer-to-tokenizer';
  const transferTitle =
    selectedCandidates.length === 1
      ? `Off-ramp proposal · ${formatAtomicAmount(selectedRaw, tokens.stablecoin)}`
      : selectedBatchCount === 1
        ? `Off-ramp sealed batch · ${formatAtomicAmount(selectedRaw, tokens.stablecoin)}`
        : `Off-ramp ${selectedBatchCount} sealed batches · ${formatAtomicAmount(selectedRaw, tokens.stablecoin)}`;
  const transferDescription =
    selectedCandidates.length === 1
      ? `Transfer the available ${tokens.stablecoin} to the vault’s off-ramp destination.`
      : selectedBatchCount === 1
        ? `Transfer ${selectedCandidates.length} subscriptions in one transaction.`
        : 'Transfer the selected subscriptions in one transaction.';

  useEffect(() => {
    setCompletedTransferAccounts([]);
    setConfirmedSelectionKey((current) => (current === selectionKey ? current : ''));
  }, [selectionKey]);

  const toggleCandidate = (proposalAccount: string) => {
    setSelectedProposalAccounts((current) =>
      current.includes(proposalAccount)
        ? current.filter((value) => value !== proposalAccount)
        : current.length >= MAX_OFFRAMP_BATCH_SIZE
          ? current
          : [...current, proposalAccount]
    );
  };

  return (
    <section id='offramp-kickoff' className='grid gap-5 rounded-[20px] border border-[#e4e4e4] bg-white p-5 md:p-6'>
      <div className='flex flex-col gap-3 md:flex-row md:items-end md:justify-between'>
        <div>
          <h2 className='m-0 mt-2 text-[20px] font-semibold leading-6 text-[#1b1a1a]'>{tokens.stablecoin} off-ramp</h2>
          <p className='m-0 mt-2 max-w-[760px] text-[13px] leading-5 text-[#777777]'>
            Select subscription requests from a sealed batch whose cutoff has passed to review their {tokens.stablecoin} transfer.
          </p>
        </div>
        <span
          className={`inline-flex h-8 w-fit items-center gap-2 rounded-full px-3 text-[11px] font-semibold ${kickoffReady ? 'bg-emerald-50 text-emerald-700' : 'bg-[#f4f4f4] text-[#555555]'}`}
        >
          {kickoffReady ? <CheckCircle2 size={14} aria-hidden='true' /> : null}
          {kickoffReady ? 'Ready to approve' : 'Select requests to review'}
        </span>
      </div>

      <SettlementCycleIndicator
        cycle={cycle}
        now={now}
        readyCount={candidates.length}
        waitingCount={waitingSubscriptions.length}
        unavailable={Boolean(proposalFeedError)}
        waitingReason={
          !destinationReady
            ? 'Configure the off-ramp destination before approval.'
            : !candidates.length && cutoffReachedCount > 0
              ? 'Create and seal an eligible batch in SPC before approving its transfer.'
              : undefined
        }
      />

      <div className='grid gap-3 md:grid-cols-3'>
        <div className='rounded-[12px] border border-[#eeeeee] bg-[#fbfbfb] p-4'>
          <span className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Available to transfer</span>
          <strong className='mt-2 block text-[20px] font-semibold text-[#111111]'>{formatAtomicAmount(availableRaw, tokens.stablecoin)}</strong>
          <span className='mt-1 block text-[11px] text-[#777777]'>
            {candidates.length} eligible subscription{candidates.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className='rounded-[12px] border border-[#eeeeee] bg-[#fbfbfb] p-4'>
          <span className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Selected to transfer</span>
          <strong className='mt-2 block text-[20px] font-semibold text-[#111111]'>{formatAtomicAmount(selectedRaw, tokens.stablecoin)}</strong>
          <span className='mt-1 block text-[11px] text-[#777777]'>
            {selectedBatchCount} sealed batch{selectedBatchCount === 1 ? '' : 'es'} · {selectedCandidates.length} proposal
            {selectedCandidates.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className='rounded-[12px] border border-[#eeeeee] bg-[#fbfbfb] p-4'>
          <span className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Off-ramp destination</span>
          <strong className='mt-2 block break-all font-mono text-[12px] font-semibold text-[#111111]'>{destination || 'Not configured'}</strong>
          <span className='mt-1 block text-[11px] text-[#777777]'>Pinned in live vault config</span>
        </div>
      </div>

      {proposalFeedError ? (
        <div className='rounded-[10px] border border-[#f0d1d1] bg-[#fff7f7] p-4 text-[13px] leading-5 text-[#8a1f1f]'>
          Live proposal data could not be loaded: {proposalFeedError}
        </div>
      ) : null}

      <div className='grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]'>
        <section className='grid gap-3 rounded-[12px] border border-[#eeeeee] bg-[#fbfbfb] p-4'>
          <div>
            <h3 className='m-0 text-[15px] font-semibold text-[#111111]'>1. Select a sealed batch</h3>
          </div>
          {candidates.length ? (
            <div className='grid gap-2'>
              {batches.map((batch) => {
                const selectedCount = batch.candidates.filter(({ proposal }) => selectedProposalAccounts.includes(proposal.proposalAccount)).length;
                const batchSelected = selectedCount === batch.candidates.length;
                return (
                  <div key={batch.key} className='rounded-[10px] border border-[#dddddd] bg-white p-3'>
                    <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
                      <div className='min-w-0'>
                        <span className='block text-[12px] font-semibold text-[#111111]'>Sealed batch {batch.snapshotId ?? '—'}</span>
                        <span className='mt-1 block truncate font-mono text-[10px] text-[#888888]' title={batch.snapshotAccount}>
                          {batch.candidates.length} proposal{batch.candidates.length === 1 ? '' : 's'} · {formatAtomicAmount(batch.totalRaw, tokens.stablecoin)}{' '}
                          · {shortManagementAddress(batch.snapshotAccount)}
                        </span>
                      </div>
                      <button
                        type='button'
                        onClick={() => {
                          const batchAccounts = batch.candidates.map(({ proposal }) => proposal.proposalAccount);
                          const batchAccountSet = new Set(batchAccounts);
                          setSelectedProposalAccounts((current) => {
                            const allSelected = batchAccounts.every((account) => current.includes(account));
                            return allSelected
                              ? current.filter((account) => !batchAccountSet.has(account))
                              : [...new Set([...current, ...batchAccounts])].slice(0, MAX_OFFRAMP_BATCH_SIZE);
                          });
                        }}
                        className='h-8 shrink-0 rounded-[7px] border border-[#111111] bg-white px-3 text-[11px] font-semibold text-[#111111] hover:bg-[#eeeeee]'
                      >
                        {batchSelected ? 'Remove batch' : 'Select batch'}
                      </button>
                    </div>
                    <div className='mt-3 grid gap-2 border-t border-[#eeeeee] pt-3'>
                      {batch.candidates.map(({ proposal, remainingRaw }) => {
                        const selected = selectedProposalAccounts.includes(proposal.proposalAccount);
                        return (
                          <label
                            key={proposal.proposalAccount}
                            className={`grid cursor-pointer gap-3 rounded-[8px] border p-2.5 transition sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center ${selected ? 'border-[#ff5637] bg-[#fffaf8]' : 'border-[#eeeeee] bg-white hover:border-[#bbbbbb]'}`}
                          >
                            <input
                              type='checkbox'
                              checked={selected}
                              onChange={() => toggleCandidate(proposal.proposalAccount)}
                              disabled={!selected && selectedCandidates.length >= MAX_OFFRAMP_BATCH_SIZE}
                              className='size-4 accent-[#ff5637]'
                            />
                            <span className='min-w-0'>
                              <span className='block text-[12px] font-semibold text-[#111111]'>{proposal.investor || 'Unknown investor'}</span>
                              <span className='mt-1 block truncate font-mono text-[10px] text-[#888888]' title={proposal.proposalAccount}>
                                Proposal {shortManagementAddress(proposal.proposalAccount)}
                              </span>
                            </span>
                            <span className='text-[12px] font-semibold text-[#111111]'>{formatAtomicAmount(remainingRaw, tokens.stablecoin)}</span>
                          </label>
                        );
                      })}
                    </div>
                    {selectedCount > 0 && selectedCount < batch.candidates.length ? (
                      <span className='mt-2 block text-[10px] text-[#777777]'>
                        {selectedCount} of {batch.candidates.length} proposals selected for this transaction.
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className='rounded-[10px] border border-dashed border-[#cfcfcf] bg-white p-4 text-[12px] leading-5 text-[#777777]'>
              No subscription batches are ready to transfer.
            </div>
          )}
          {candidates.length ? (
            <button
              type='button'
              onClick={() => setSelectedProposalAccounts(candidates.slice(0, MAX_OFFRAMP_BATCH_SIZE).map(({ proposal }) => proposal.proposalAccount))}
              className='h-9 w-fit rounded-[8px] border border-[#111111] bg-white px-3 text-[12px] font-semibold text-[#111111] hover:bg-[#eeeeee]'
            >
              Select first {Math.min(candidates.length, MAX_OFFRAMP_BATCH_SIZE)} proposals
            </button>
          ) : null}
          {candidates.length > MAX_OFFRAMP_BATCH_SIZE ? (
            <span className='text-[11px] text-[#777777]'>
              One off-ramp transaction is limited to {MAX_OFFRAMP_BATCH_SIZE} proposals. Select another group after this one completes.
            </span>
          ) : null}
        </section>

        <section className='grid content-start gap-3 rounded-[12px] border border-[#eeeeee] bg-[#fbfbfb] p-4'>
          <div>
            <h3 className='m-0 text-[15px] font-semibold text-[#111111]'>2. Review off-ramp</h3>
          </div>
          <div className='rounded-[10px] border border-[#dddddd] bg-white p-4'>
            <span className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Transfer amount</span>
            <strong className='mt-2 block text-[24px] font-semibold tracking-[-0.02em] text-[#111111]'>
              {formatAtomicAmount(selectedRaw, tokens.stablecoin)}
            </strong>
            <span className='mt-1 block text-[11px] text-[#777777]'>
              {selectedBatchCount} sealed batch{selectedBatchCount === 1 ? '' : 'es'} · {selectedCandidates.length} proposal
              {selectedCandidates.length === 1 ? '' : 's'}
            </span>
          </div>
          <button
            type='button'
            onClick={() => setConfirmationOpen(true)}
            disabled={!kickoffReady}
            className='h-10 rounded-[8px] bg-[#ff5637] px-4 text-[13px] font-semibold text-white hover:bg-[#ed3d2d] disabled:cursor-not-allowed disabled:opacity-40'
          >
            Review and confirm
          </button>
          {confirmationReady ? (
            <div className='rounded-[8px] bg-emerald-50 px-3 py-2 text-[12px] leading-5 text-emerald-700'>Review complete. Awaiting submission.</div>
          ) : null}
        </section>
      </div>

      {confirmationOpen ? (
        <OperationReviewModal
          title={confirmationReady ? 'Submit off-ramp' : 'Confirm off-ramp'}
          dismissible={!transactionBusy}
          onClose={() => setConfirmationOpen(false)}
        >
          {confirmationReady ? (
            <div className='grid gap-4'>
              <div className='flex justify-end'>
                <button
                  type='button'
                  onClick={() => {
                    setConfirmedSelectionKey('');
                    setCompletedTransferAccounts([]);
                  }}
                  disabled={transactionBusy || completedTransferAccounts.length === selectedCandidates.length}
                  className='h-9 shrink-0 rounded-[8px] border border-[#171717] bg-white px-3 text-[12px] font-semibold text-[#171717] hover:bg-[#171717] hover:text-white'
                >
                  Back to review
                </button>
              </div>

              <ContractSimulationCard
                curator={curator}
                instructionName='transfer_to_tokenizer'
                operation={transferOperation}
                title={transferTitle}
                description={transferDescription}
                isSubmitting={isSubmitting}
                submitDisabled={isSubmitting || completedTransferAccounts.length === selectedCandidates.length}
                simple
                hidePrepareAction
                onBusyChange={setTransactionBusy}
                onConfirmed={(confirmation) => {
                  if (confirmation.transactionCount !== 1) return;
                  const submittedAccounts = selectedCandidates.map(({ proposal }) => proposal.proposalAccount);
                  if (localDemo) {
                    const nextHandoffs = { ...readDemoOfframpHandoffs() };
                    submittedAccounts.forEach((proposalAccount) => {
                      nextHandoffs[proposalAccount] = nextHandoffs[proposalAccount] ?? createDemoOfframpHandoff();
                    });
                    writeDemoOfframpHandoffs(nextHandoffs);
                  }
                  setSubmittedTransferAccounts((current) => [...new Set([...current, ...submittedAccounts])]);
                  setCompletedTransferAccounts(submittedAccounts);
                }}
                simulationInput={
                  selectedCandidates.length === 1
                    ? { accountOverrides: { proposal: selectedCandidates[0].proposal.proposalAccount } }
                    : { batchProposalAddresses: selectedCandidates.map(({ proposal }) => proposal.proposalAccount) }
                }
              />
              {completedTransferAccounts.length === selectedCandidates.length ? (
                <Link
                  to={settlementHref}
                  reloadDocument
                  className='inline-flex h-10 items-center justify-center gap-2 rounded-[8px] bg-[#171717] px-4 text-[13px] font-semibold text-white hover:bg-[#333333]'
                >
                  Continue to Settlements
                  <ArrowRight size={14} aria-hidden='true' />
                </Link>
              ) : null}
            </div>
          ) : (
            <div className='grid gap-4'>
              <TransactionReviewSummary
                amount={formatAtomicAmount(selectedRaw, tokens.stablecoin)}
                amountLabel={`${tokens.stablecoin} to transfer`}
                destination={destination}
                destinationLabel='Off-ramp destination'
                details={[
                  {
                    label: 'Selected requests',
                    value: `${selectedCandidates.length} subscriptions across ${selectedBatchCount} sealed batch${selectedBatchCount === 1 ? '' : 'es'}`,
                  },
                ]}
              />

              <div className='grid gap-2 rounded-[12px] border border-[#e4e4e4] bg-white p-4'>
                <h3 className='m-0 text-[14px] font-semibold text-[#111111]'>Included subscriptions</h3>
                {selectedCandidates.map(({ proposal, remainingRaw }) => (
                  <div
                    key={proposal.proposalAccount}
                    className='flex flex-col gap-1 border-t border-[#eeeeee] pt-2 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between'
                  >
                    <span className='min-w-0 text-[12px] text-[#555555]'>
                      <span className='font-semibold text-[#111111]'>{proposal.investor || 'Unknown investor'}</span>
                      <span className='ml-2 font-mono text-[10px] text-[#888888]'>{shortManagementAddress(proposal.proposalAccount)}</span>
                    </span>
                    <span className='text-[12px] font-semibold text-[#111111]'>{formatAtomicAmount(remainingRaw, tokens.stablecoin)}</span>
                  </div>
                ))}
              </div>

              <div className='flex flex-col-reverse gap-2 sm:flex-row sm:justify-end'>
                <button
                  type='button'
                  onClick={() => setConfirmationOpen(false)}
                  className='h-10 rounded-[8px] border border-[#dddddd] bg-white px-4 text-[13px] font-semibold text-[#333333] hover:bg-[#eeeeee]'
                >
                  Back
                </button>
                <button
                  type='button'
                  disabled={!kickoffReady}
                  onClick={() => {
                    setConfirmedSelectionKey(selectionKey);
                    setCompletedTransferAccounts([]);
                  }}
                  className='h-10 rounded-[8px] bg-[#ff5637] px-4 text-[13px] font-semibold text-white hover:bg-[#ed3d2d] disabled:cursor-not-allowed disabled:opacity-40'
                >
                  Confirm and continue
                </button>
              </div>
            </div>
          )}
        </OperationReviewModal>
      ) : null}
    </section>
  );
}

export default function VaultManagementScreen({ curator, isSubmitting }: { curator: CuratorState; isSubmitting: boolean }) {
  const [reviewTarget, setReviewTarget] = useState<ReviewTarget | null>(null);
  const [flowSelection, setFlowSelection] = useState({ deposits: true, redemptions: true });
  const [transactionBusy, setTransactionBusy] = useState(false);
  const liveConfig = curator.contract.vaultConfig;
  const tokens = tokenLabels(liveConfig);
  const depositsPaused = Boolean(liveConfig?.depositsPaused);
  const redemptionsPaused = Boolean(liveConfig?.redemptionsPaused);
  const flowsPaused = depositsPaused || redemptionsPaused;
  const selectedFlows = {
    deposits: flowSelection.deposits && (!flowsPaused || depositsPaused),
    redemptions: flowSelection.redemptions && (!flowsPaused || redemptionsPaused),
  };
  const emergencyStop = Boolean(liveConfig?.emergencyStop);
  const liquidityOperation = flowsPaused
    ? { operation: 'resume-vault', instructionName: 'resume', label: 'Resume investor flows' }
    : { operation: 'pause-vault', instructionName: 'pause', label: 'Pause investor flows' };
  const emergencyOperation = emergencyStop
    ? { operation: 'lift-emergency-stop', instructionName: 'lift_emergency_stop', label: 'Lift emergency stop' }
    : { operation: 'engage-emergency-stop', instructionName: 'engage_emergency_stop', label: 'Engage emergency stop' };

  return (
    <section className='grid gap-7'>
      <OfframpKickoff curator={curator} isSubmitting={isSubmitting} />

      <section id='critical-controls' className='grid gap-5 rounded-[20px] border border-[#e4e4e4] bg-white p-5 md:p-6'>
        <div className='flex flex-col gap-3 md:flex-row md:items-end md:justify-between'>
          <div>
            <span className='text-[11px] font-semibold uppercase tracking-[0.12em] text-[#ff5637]'>Primary operations</span>
            <h2 className='m-0 mt-2 text-[20px] font-semibold leading-6 text-[#1b1a1a]'>Vault controls</h2>
            <p className='m-0 mt-2 max-w-[680px] text-[13px] leading-5 text-[#777777]'>
              Choose an action, then review the wallet and simulation details in a focused workspace.
            </p>
          </div>
          <span className='inline-flex h-8 w-fit items-center rounded-full bg-[#f4f4f4] px-3 text-[11px] font-semibold text-[#555555]'>
            Review required before signing
          </span>
        </div>

        <div className='grid gap-3 lg:grid-cols-2'>
          <OperationActionCard
            icon={flowsPaused ? Play : Pause}
            label='Investor flows'
            title={liquidityOperation.label}
            description='Change deposit and redemption availability based on the current live vault state.'
            onReview={() => {
              setFlowSelection({ deposits: true, redemptions: true });
              setReviewTarget('liquidity');
            }}
            tone={flowsPaused ? 'neutral' : 'warning'}
          />
          <OperationActionCard
            icon={ShieldAlert}
            label='Incident response'
            title={emergencyOperation.label}
            description='Apply or clear the vault-wide emergency restriction during incident response.'
            onReview={() => setReviewTarget('emergency')}
            tone={emergencyStop ? 'neutral' : 'danger'}
          />
        </div>
      </section>

      <section className='grid gap-3'>
        <div className='px-1 pb-1'>
          <span className='text-[11px] font-semibold uppercase tracking-[0.12em] text-[#999999]'>On demand</span>
          <h2 className='m-0 mt-1.5 text-[18px] font-semibold text-[#1b1a1a]'>Security & administration</h2>
          <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>Open only the tools needed for the current task.</p>
        </div>
        <VaultAccessControls curator={curator} isSubmitting={isSubmitting} />
        <EmergencyEventHistory curator={curator} />
      </section>

      <CuratorFooter />

      {reviewTarget ? (
        <OperationReviewModal
          title={reviewTarget === 'liquidity' ? liquidityOperation.label : emergencyOperation.label}
          description={
            reviewTarget === 'liquidity'
              ? 'Verify the current state, simulate the flow-control instruction, and review the connected signing wallet.'
              : 'Verify the incident-response instruction and signing authority before submitting it to the vault.'
          }
          dismissible={!transactionBusy}
          onClose={() => setReviewTarget(null)}
        >
          {reviewTarget === 'liquidity' ? (
            <div className='grid gap-4'>
              <fieldset disabled={isSubmitting || transactionBusy} className='rounded-[12px] border border-[#e4e4e4] bg-white p-4'>
                <legend className='px-1 text-[14px] font-semibold text-[#111111]'>Select flows to {flowsPaused ? 'resume' : 'pause'}</legend>
                <p className='m-0 mb-3 text-[13px] text-[#777777]'>Unselected flows keep their current state.</p>
                <div className='flex flex-wrap gap-5'>
                  {(
                    [
                      { name: 'deposits', label: 'Deposits', paused: depositsPaused },
                      { name: 'redemptions', label: 'Redemptions', paused: redemptionsPaused },
                    ] as const
                  ).map(({ name, label, paused }) => (
                    <label key={name} className='flex items-center gap-2 text-[13px] text-[#333333]'>
                      <input
                        type='checkbox'
                        checked={selectedFlows[name]}
                        disabled={flowsPaused && !paused}
                        onChange={(event) => setFlowSelection((current) => ({ ...current, [name]: event.target.checked }))}
                        className='size-4 accent-[#ff5637] disabled:opacity-40'
                      />
                      {label}
                      <span className='text-[#777777]'>({paused ? 'paused' : 'open'})</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {selectedFlows.deposits || selectedFlows.redemptions ? (
                <ContractSimulationCard
                  curator={curator}
                  instructionName={liquidityOperation.instructionName}
                  operation={liquidityOperation.operation}
                  title={liquidityOperation.label}
                  description={`${flowsPaused ? 'Resume' : 'Pause'} the selected investor flows on the live vault.`}
                  isSubmitting={isSubmitting}
                  onBusyChange={setTransactionBusy}
                  simulationInput={{
                    argOverrides: {
                      deposits: String(selectedFlows.deposits),
                      redemptions: String(selectedFlows.redemptions),
                    },
                  }}
                />
              ) : (
                <p className='m-0 text-[13px] text-[#777777]'>Select at least one flow to continue.</p>
              )}
            </div>
          ) : null}
          {reviewTarget === 'emergency' ? (
            <ContractSimulationCard
              curator={curator}
              instructionName={emergencyOperation.instructionName}
              operation={emergencyOperation.operation}
              title={emergencyOperation.label}
              description='Use the vault-wide emergency stop for incident response and recovery.'
              isSubmitting={isSubmitting}
            />
          ) : null}
        </OperationReviewModal>
      ) : null}
    </section>
  );
}
