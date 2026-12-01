import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink } from 'lucide-react';
import { Link } from 'react-router';

import {
  createDemoOfframpHandoff,
  DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT,
  isDemoOfframpHandoffComplete,
  readDemoChainlinkPrice,
  readDemoOfframpHandoffs,
  writeDemoOfframpHandoffs,
  type DemoOfframpHandoffs,
} from '../../../app/productData';
import type { CuratorState } from '../../../app/types';
import { tokenLabels, type TokenLabels } from '../../../app/tokenLabels';
import { deriveSnapshotPda } from '../../../chain/contracts/addresses';
import { getCuratorRpcUrl, isLocalSolanaRpc } from '../../../chain/contracts/runtime';
import { loadCuratorOraclePrice, type CuratorOraclePrice } from '../../../chain/contracts/vaultState';
import ContractSimulationCard from '../ContractSimulationCard';
import TransactionReviewSummary from '../TransactionReviewSummary';
import {
  type SettlementRow,
  rawScale,
  isValidPublicKey,
  isValidU64String,
  atomicUiAmount,
  rawBigInt,
  remainingRaw,
  isCurrentBatchRow,
  formatRawAmount,
  formatRawAmountWithUnit,
  decimalToAtomic,
  toAmount,
  shortValue,
  settlementOfframpValue,
  settlementRowKey,
  deriveInvestorTokenAccount,
  investorMintAllocations,
  mintBatchIsClosed,
} from './settlementModel';
import { mintBatchDraftKey, mintDraftStorage, readMintBatchDraft, saveMintBatchDraft } from './mintBatchDraft';

function BlockedSettlementCard({ detail, title }: { detail: string; title: string }) {
  return (
    <article className='rounded-[12px] border border-dashed border-[#cfcfcf] bg-[#f7f7f7] p-4'>
      <h3 className='m-0 text-[16px] font-semibold text-[#111111]'>{title}</h3>
      <p className='m-0 mt-2 text-[13px] leading-5 text-[#777777]'>{detail}</p>
    </article>
  );
}

function WorkflowStep({
  number,
  title,
  detail,
  children,
  collapsible = false,
  open = false,
}: {
  number: string;
  title: string;
  detail: string;
  children: ReactNode;
  collapsible?: boolean;
  open?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(open);

  useEffect(() => {
    setIsOpen(open);
  }, [open]);

  if (collapsible) {
    return (
      <details open={isOpen} onToggle={(event) => setIsOpen(event.currentTarget.open)} className='group rounded-[12px] border border-[#dedede] bg-white'>
        <summary className='flex cursor-pointer list-none items-start justify-between gap-4 p-4 [&::-webkit-details-marker]:hidden'>
          <span className='flex min-w-0 items-start gap-3'>
            <span className='grid size-7 shrink-0 place-items-center rounded-full bg-[#1b1a1a] text-[12px] font-bold text-white'>{number}</span>
            <span>
              <strong className='block text-[16px] font-semibold text-[#111111]'>{title}</strong>
              <span className='mt-1 block text-[13px] leading-5 text-[#777777]'>{detail}</span>
            </span>
          </span>
          <ChevronDown size={17} className='mt-1 shrink-0 text-[#777777] transition group-open:rotate-180' aria-hidden='true' />
        </summary>
        <div className='grid gap-4 border-t border-[#eeeeee] p-4'>{children}</div>
      </details>
    );
  }

  return (
    <section className='grid gap-4 rounded-[12px] border border-[#dedede] bg-white p-4'>
      <div className='flex items-start gap-3'>
        <span className='grid size-7 shrink-0 place-items-center rounded-full bg-[#1b1a1a] text-[12px] font-bold text-white'>{number}</span>
        <div>
          <h3 className='m-0 text-[16px] font-semibold text-[#111111]'>{title}</h3>
          <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>{detail}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function SettlementActionCard(props: ComponentProps<typeof ContractSimulationCard>) {
  return <ContractSimulationCard {...props} hidePrepareAction simple />;
}

function RejectInvestmentAction({
  curator,
  isSubmitting,
  row,
  onConfirmed,
}: {
  curator: CuratorState;
  isSubmitting: boolean;
  row: SettlementRow;
  onConfirmed?: () => void;
}) {
  const liveConfig = curator.contract.vaultConfig;
  const tokens = tokenLabels(liveConfig);
  const proposalAccount = row.proposalAccount ?? '';
  const investor = row.investor;
  const investorStablecoinAccount = deriveInvestorTokenAccount(investor, liveConfig?.stablecoinMint);
  const remainingStablecoinRaw = remainingRaw(row.proposalAmountRaw, row.nettedAmountRaw);
  const [rejected, setRejected] = useState(false);
  const rejectable = row.type === 'Subscribe' && row.status === 'Pending' && !row.depositSnapshotAccount && rawBigInt(row.nettedAmountRaw) === 0n;
  const refundAccountsReady = Boolean(isValidPublicKey(proposalAccount) && isValidPublicKey(investor) && investorStablecoinAccount);

  if (!rejectable && !rejected) return null;

  if (rejected) {
    return (
      <div className='flex items-start gap-3 rounded-[10px] border border-emerald-200 bg-emerald-50 p-4 text-[13px] leading-5 text-emerald-800'>
        <CheckCircle2 size={17} className='mt-0.5 shrink-0' aria-hidden='true' />
        <div>
          <strong className='font-semibold'>Refund confirmed on-chain.</strong>
          <p className='m-0 mt-1'>The investor has been repaid in full and the proposal is closed, so it will not reach settlement.</p>
        </div>
      </div>
    );
  }

  return (
    <div className='grid gap-3 rounded-[10px] border border-[#f0d9d5] bg-[#fdf6f5] p-4'>
      <div>
        <h4 className='m-0 text-[14px] font-semibold text-[#111111]'>Or return the {tokens.stablecoin} to this investor</h4>
        <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>
          Refund the deposit, including the entry fee, and close this request. Available only for unprocessed requests that have not joined a batch.
        </p>
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='rounded-[9px] border border-[#eddedb] bg-white p-3'>
          <span className='block text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Refund to investor</span>
          <strong className='mt-1 block text-[16px] text-[#111111]'>{formatRawAmountWithUnit(remainingStablecoinRaw, tokens.stablecoin)}</strong>
        </div>
        <div className='rounded-[9px] border border-[#eddedb] bg-white p-3'>
          <span className='block text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Destination</span>
          <strong className='mt-1 block truncate font-mono text-[11px] text-[#111111]' title={investorStablecoinAccount || undefined}>
            {shortValue(investorStablecoinAccount || 'Unavailable')}
          </strong>
        </div>
      </div>
      {!refundAccountsReady ? (
        <BlockedSettlementCard
          title={`Investor ${tokens.stablecoin} account is unavailable`}
          detail='The investor wallet and the live vault stablecoin mint must both be valid so the backend can derive the refund destination.'
        />
      ) : (
        <SettlementActionCard
          curator={curator}
          instructionName='reject_investment'
          operation='reject-investment'
          title='Reject and refund this investment'
          description='Returns the full deposit to the investor and closes the proposal. This cannot be undone — the investor would have to subscribe again.'
          isSubmitting={isSubmitting}
          submitLabel='Reject and refund'
          simulationInput={{
            investorAddress: investor,
            accountOverrides: {
              proposal: proposalAccount,
              investor,
              investor_stablecoin: investorStablecoinAccount,
            },
          }}
          onConfirmed={() => {
            setRejected(true);
            onConfirmed?.();
          }}
        />
      )}
    </div>
  );
}

const inlineHandoffFields = [
  { field: 'providerReference', label: 'OpenPayd confirmation', party: 'OpenPayd', placeholder: 'Enter provider reference' },
  { field: 'cashReceiptReference', label: 'Cash receipt', party: 'SPC USD account', placeholder: 'Enter cash receipt reference' },
  { field: 'settlementReference', label: 'JPM loan-note trade', party: 'JPM trading desk', placeholder: 'Enter trade reference' },
] as const;

function InlineExternalHandoff({ rows, tokens }: { rows: SettlementRow[]; tokens: TokenLabels }) {
  const proposalAccounts = useMemo(() => rows.map((row) => row.proposalAccount).filter((value): value is string => Boolean(value)), [rows]);
  const [handoffs, setHandoffs] = useState<DemoOfframpHandoffs>(() => readDemoOfframpHandoffs());

  useEffect(() => {
    const syncHandoffs = () => setHandoffs(readDemoOfframpHandoffs());
    window.addEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
    return () => window.removeEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
  }, []);

  useEffect(() => {
    const missingAccounts = proposalAccounts.filter((proposalAccount) => !handoffs[proposalAccount]);
    if (!missingAccounts.length) return;
    const next = { ...handoffs };
    const shared = proposalAccounts.map((proposalAccount) => handoffs[proposalAccount]).find(Boolean) ?? createDemoOfframpHandoff();
    missingAccounts.forEach((proposalAccount) => {
      next[proposalAccount] = { ...shared, updatedAt: new Date().toISOString() };
    });
    setHandoffs(next);
    writeDemoOfframpHandoffs(next);
  }, [handoffs, proposalAccounts]);

  const sharedHandoff = useMemo(
    () => proposalAccounts.map((proposalAccount) => handoffs[proposalAccount]).find(Boolean) ?? createDemoOfframpHandoff(),
    [handoffs, proposalAccounts]
  );
  const allComplete = proposalAccounts.length > 0 && isDemoOfframpHandoffComplete(sharedHandoff);

  const updateField = (field: keyof Omit<DemoOfframpHandoffs[string], 'updatedAt'>, value: string) => {
    const next = { ...handoffs };
    proposalAccounts.forEach((proposalAccount) => {
      next[proposalAccount] = {
        ...(handoffs[proposalAccount] ?? sharedHandoff),
        [field]: value,
        updatedAt: new Date().toISOString(),
      };
    });
    setHandoffs(next);
    writeDemoOfframpHandoffs(next);
  };

  return (
    <section className='grid gap-4 rounded-[12px] border border-[#d9e7f2] bg-[#f7fbfe] p-4'>
      <div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <span className='text-[10px] font-black uppercase tracking-[0.1em] text-[#31739e]'>Next step</span>
          <h3 className='m-0 mt-1 text-[17px] font-semibold text-[#111111]'>Complete the off-ramp handoff</h3>
          <p className='m-0 mt-1 max-w-2xl text-[12px] leading-5 text-[#5d7180]'>
            Enter the records received after the transfer. These unlock the per-investor mint amounts for this sealed batch.
          </p>
        </div>
        <span
          className={`inline-flex h-7 w-fit items-center gap-2 rounded-full px-3 text-[10px] font-semibold ${allComplete ? 'bg-emerald-100 text-emerald-700' : 'bg-white text-[#b44436]'}`}
        >
          <span className={`size-2 rounded-full ${allComplete ? 'bg-emerald-500' : 'bg-[#d96858]'}`} />
          {allComplete ? 'Complete' : 'Needs information'}
        </span>
      </div>

      <div className='grid gap-3 rounded-[10px] border border-[#e1ebf2] bg-white p-3'>
        <div>
          <strong className='block text-[12px] font-semibold text-[#111111]'>Enter once for this proposal batch</strong>
          <span className='mt-1 block text-[11px] leading-5 text-[#777777]'>
            These handoff records apply to every selected proposal below. The individual {tokens.vtoken} amounts are entered in the next step.
          </span>
        </div>
        <div className='grid gap-2 md:grid-cols-2'>
          {inlineHandoffFields.map(({ field, label, party, placeholder }) => (
            <label key={field} className='grid gap-1.5'>
              <span className='flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>
                <span>{label}</span>
                <span className='normal-case tracking-normal text-[#999999]'>{party}</span>
              </span>
              <input
                value={sharedHandoff[field]}
                onChange={(event) => updateField(field, event.currentTarget.value)}
                placeholder={placeholder}
                inputMode='text'
                className='h-9 rounded-[7px] border border-[#dddddd] bg-white px-3 text-[12px] text-[#111111] outline-none focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
              />
            </label>
          ))}
        </div>
        <div className='grid gap-2 border-t border-[#eeeeee] pt-3'>
          <span className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Included proposals</span>
          {rows.map((row) =>
            row.proposalAccount ? (
              <div
                key={row.proposalAccount}
                className='flex flex-col gap-1 rounded-[8px] bg-[#f8fbfd] px-3 py-2 sm:flex-row sm:items-center sm:justify-between'
              >
                <span className='min-w-0'>
                  <strong className='block truncate text-[12px] font-semibold text-[#111111]'>{row.investor || 'Unknown investor'}</strong>
                  <span className='mt-1 block font-mono text-[10px] text-[#888888]'>Proposal {shortValue(row.proposalAccount)}</span>
                </span>
                <span className='text-[12px] font-semibold text-[#111111]'>{toAmount(settlementOfframpValue(row), tokens.stablecoin)}</span>
              </div>
            ) : null
          )}
        </div>
      </div>
    </section>
  );
}

export default function BatchSettlementWorkflow({
  curator,
  isSubmitting,
  pendingRows,
  queueError,
  selectedRows,
  existingSnapshotId,
  onChainConfirmed,
}: {
  curator: CuratorState;
  isSubmitting: boolean;
  pendingRows: SettlementRow[];
  queueError?: string;
  selectedRows: SettlementRow[];
  existingSnapshotId?: string;
  onChainConfirmed?: () => void;
}) {
  const liveConfig = curator.contract.vaultConfig;
  const tokens = tokenLabels(liveConfig);
  const localOracleDemo = isLocalSolanaRpc(getCuratorRpcUrl());
  const [handoffVersion, setHandoffVersion] = useState(0);
  const demoOfframpHandoffs = useMemo(
    () => (localOracleDemo ? readDemoOfframpHandoffs() : {}),
    [curator.contract.lastSimulation, handoffVersion, localOracleDemo]
  );
  useEffect(() => {
    const syncHandoffs = () => setHandoffVersion((current) => current + 1);
    window.addEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
    return () => window.removeEventListener(DEMO_OFFRAMP_HANDOFF_UPDATED_EVENT, syncHandoffs);
  }, []);
  const reopenedFromOfframp = Boolean(existingSnapshotId);
  // Snapshot IDs are PDA seeds. A fresh ID prevents a second local demo from
  // colliding with an already-created snapshot while keeping the ID stable for
  // the whole create → add → seal workflow.
  const [snapshotId] = useState(() => existingSnapshotId?.trim() || String(Date.now()));
  const draftKey = mintBatchDraftKey(getCuratorRpcUrl(), liveConfig?.vault || curator.contract.vaultPda, snapshotId);
  const [batchCreateConfirmed, setBatchCreateConfirmed] = useState(reopenedFromOfframp);
  const [batchSealConfirmed, setBatchSealConfirmed] = useState(reopenedFromOfframp);
  const [offrampStepOpen, setOfframpStepOpen] = useState(reopenedFromOfframp);
  const [lockedNav, setLockedNav] = useState(() => {
    return localOracleDemo ? readDemoChainlinkPrice(curator.navDraft || '') : curator.navDraft || '';
  });
  const [liveOraclePrice, setLiveOraclePrice] = useState<CuratorOraclePrice | null>(null);
  const [liveOraclePriceState, setLiveOraclePriceState] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [allocationInputs, setAllocationInputs] = useState<Record<string, string>>(() => readMintBatchDraft(mintDraftStorage(), draftKey));
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [signingAllocationKeys, setSigningAllocationKeys] = useState<Set<string>>(() => new Set());
  const [settledSubscriptionKeys, setSettledSubscriptionKeys] = useState<Set<string>>(new Set());
  const [rejectedSubscriptionKeys, setRejectedSubscriptionKeys] = useState<Set<string>>(new Set());
  const [closeConfirmed, setCloseConfirmed] = useState(false);
  const batchClosed = closeConfirmed || mintBatchIsClosed(selectedRows);
  const [redemptionBatchFinalized, setRedemptionBatchFinalized] = useState(false);

  useEffect(() => {
    let active = true;
    setLiveOraclePriceState('loading');
    void loadCuratorOraclePrice(liveConfig).then((price) => {
      if (!active) return;
      setLiveOraclePrice(price);
      setLiveOraclePriceState(price ? 'ready' : 'unavailable');
      if (price) {
        setLockedNav((current) => current.trim() || formatRawAmount(BigInt(price.priceRaw)));
      } else {
        setLockedNav((current) => current.trim() || (localOracleDemo ? readDemoChainlinkPrice(curator.navDraft || '') : curator.navDraft || ''));
      }
    });
    return () => {
      active = false;
    };
  }, [curator.navDraft, liveConfig, localOracleDemo]);

  const selectedSubscriptions = useMemo(() => selectedRows.filter((row) => row.type === 'Subscribe'), [selectedRows]);
  const selectedRedemptions = useMemo(() => selectedRows.filter((row) => row.type === 'Redeem'), [selectedRows]);
  const cleanSubscriptions = useMemo(
    () => selectedSubscriptions.filter((row) => (reopenedFromOfframp ? Boolean(row.proposalAccount) : isCurrentBatchRow(row))),
    [reopenedFromOfframp, selectedSubscriptions]
  );
  const cleanRedemptions = useMemo(
    () => selectedRedemptions.filter((row) => (reopenedFromOfframp ? Boolean(row.proposalAccount) : isCurrentBatchRow(row))),
    [reopenedFromOfframp, selectedRedemptions]
  );
  const activeSubscriptions = useMemo(
    () => cleanSubscriptions.filter((row) => !rejectedSubscriptionKeys.has(settlementRowKey(row))),
    [cleanSubscriptions, rejectedSubscriptionKeys]
  );
  const mixedSelection = selectedSubscriptions.length > 0 && selectedRedemptions.length > 0;
  const batchType: SettlementRow['type'] | null = mixedSelection
    ? null
    : selectedSubscriptions.length
      ? 'Subscribe'
      : selectedRedemptions.length
        ? 'Redeem'
        : null;
  const isSubscriptionBatch = batchType === 'Subscribe';
  const selectedHandoffAccounts = useMemo(
    () => activeSubscriptions.map((row) => row.proposalAccount).filter((value): value is string => Boolean(value)),
    [activeSubscriptions]
  );
  const selectedHandoffComplete =
    selectedHandoffAccounts.length > 0 && selectedHandoffAccounts.every((account) => isDemoOfframpHandoffComplete(demoOfframpHandoffs[account]));
  const localDemoHandoffAutoComplete = localOracleDemo && reopenedFromOfframp && selectedHandoffAccounts.length > 0;
  const externalHandoffReady = !isSubscriptionBatch || (reopenedFromOfframp && (!localOracleDemo || selectedHandoffComplete || localDemoHandoffAutoComplete));
  const externalHandoffPending = isSubscriptionBatch && !externalHandoffReady;
  // Keep the workflow identity stable if the indexer reorders the proposal
  // feed while a transaction is confirming. The batch itself is the same.
  const selectedRowsKey = selectedRows.map(settlementRowKey).sort().join('|');
  useEffect(() => {
    if (!reopenedFromOfframp) {
      setBatchCreateConfirmed(false);
      setBatchSealConfirmed(false);
    }
    setOfframpStepOpen(reopenedFromOfframp);
    setAllocationInputs(readMintBatchDraft(mintDraftStorage(), draftKey));
    setSettledSubscriptionKeys(new Set());
    setRejectedSubscriptionKeys(new Set());
    setCloseConfirmed(false);
    setRedemptionBatchFinalized(false);
  }, [batchType, draftKey, reopenedFromOfframp, selectedRowsKey]);
  const selectedBatchRows = batchType === 'Subscribe' ? activeSubscriptions : batchType === 'Redeem' ? selectedRedemptions : [];
  const cleanBatchRows = batchType === 'Subscribe' ? activeSubscriptions : batchType === 'Redeem' ? cleanRedemptions : [];
  const batchLabel = batchType === 'Subscribe' ? 'subscriptions' : 'redemptions';
  const batchSnapshotLabel = batchType === 'Subscribe' ? 'subscription' : 'redemption';
  const navAtomic = decimalToAtomic(lockedNav);
  const navReady = Boolean(navAtomic) && rawBigInt(navAtomic) > 0n;
  const redemptionTotalGross = useMemo(() => {
    if (!navReady) return 0n;
    const price = rawBigInt(navAtomic);
    return cleanRedemptions.reduce((total, row) => total + (rawBigInt(row.proposalAmountRaw) * price) / rawScale, 0n);
  }, [cleanRedemptions, navAtomic, navReady]);
  const selectedBatchValue = selectedBatchRows.reduce(
    (sum, row) => sum + (reopenedFromOfframp && row.type === 'Subscribe' ? atomicUiAmount(row.offrampedAmountRaw) || row.amountValue : row.amountValue),
    0
  );
  const investorAllocations = useMemo(
    () => investorMintAllocations(activeSubscriptions, allocationInputs, settledSubscriptionKeys),
    [activeSubscriptions, allocationInputs, settledSubscriptionKeys]
  );
  useEffect(() => {
    const pendingDrafts = batchClosed
      ? {}
      : Object.fromEntries(
          investorAllocations.filter(({ key, settled }) => !settled && Boolean(allocationInputs[key])).map(({ key }) => [key, allocationInputs[key]])
        );
    setDraftSaveFailed(!saveMintBatchDraft(mintDraftStorage(), draftKey, pendingDrafts));
  }, [allocationInputs, batchClosed, draftKey, investorAllocations]);
  const allocationsReady = !isSubscriptionBatch || (investorAllocations.length > 0 && investorAllocations.every((allocation) => allocation.valid));

  const batchProposalList = cleanBatchRows.map((row) => row.proposalAccount).filter((value): value is string => Boolean(value));
  const batchIdsReady = isValidU64String(snapshotId);
  const snapshotReady = batchIdsReady && batchProposalList.length > 0;
  const batchReady = snapshotReady && batchCreateConfirmed && batchSealConfirmed && allocationsReady && !externalHandoffPending;
  const settlementActionsReady = snapshotReady && batchCreateConfirmed && batchSealConfirmed && !batchClosed && !externalHandoffPending;
  const allSubscriptionsSettled = isSubscriptionBatch && investorAllocations.length > 0 && investorAllocations.every(({ settled }) => settled);
  const setAllocationBusy = (key: string, busy: boolean) => {
    setSigningAllocationKeys((current) => {
      const next = new Set(current);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  const handleBatchCreated = () => {
    setBatchCreateConfirmed(true);
    setBatchSealConfirmed(true);
    if (isSubscriptionBatch) setOfframpStepOpen(true);
    onChainConfirmed?.();
  };
  const batchSnapshotInput = { snapshotId: snapshotId.trim() };
  const batchArgOverrides: Record<string, string> = {
    proposal_addresses: batchProposalList.join('\n'),
    ...(batchType === 'Subscribe' ? {} : { total_gross_stablecoin: redemptionTotalGross.toString() }),
  };
  const batchLifecycleInput = {
    snapshotId: snapshotId.trim(),
    argOverrides: batchArgOverrides,
  };
  const subscriptionSnapshotAddress = useMemo(() => {
    if (!batchIdsReady) return '';
    return deriveSnapshotPda('deposit', BigInt(snapshotId));
  }, [batchIdsReady, snapshotId]);

  return (
    <section id='settlement-batch-workspace' className='grid scroll-mt-6 gap-4 rounded-[12px] border border-[#d8d8d8] bg-[#fbfbfb] p-5'>
      <div className='flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between'>
        <div>
          <h2 className='m-0 mt-1 text-[20px] font-semibold text-[#111111]'>{reopenedFromOfframp ? 'Mint off-ramped batch' : 'Prepare settlement'}</h2>
        </div>
        <span className='inline-flex h-8 w-fit items-center rounded-full bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'>
          {reopenedFromOfframp ? `${selectedRows.length} requests` : `${selectedRows.length} of ${pendingRows.length} pending selected`}
        </span>
      </div>

      {queueError ? (
        <div className='flex items-start gap-3 rounded-[10px] border border-[#f0d1d1] bg-[#fff7f7] p-4 text-[13px] leading-5 text-[#8a1f1f]'>
          <AlertTriangle size={18} className='mt-0.5 shrink-0' aria-hidden='true' />
          <div>
            <strong className='block font-semibold'>Batch setup is paused</strong>
            <p className='m-0 mt-1'>
              The pending queue is unavailable, so there are no requests to add to a batch yet. Retry the queue above before preparing settlement.
            </p>
          </div>
        </div>
      ) : !selectedRows.length ? (
        <div className='rounded-[10px] border border-dashed border-[#cfcfcf] bg-white p-4 text-[13px] leading-5 text-[#777777]'>
          <strong className='block font-semibold text-[#555555]'>No requests selected</strong>
          <span className='mt-1 block'>Select requests from the queue to create a batch.</span>
        </div>
      ) : mixedSelection ? (
        <BlockedSettlementCard
          title='Choose one batch direction'
          detail='A batch contains subscriptions or redemptions, never both. Clear the current selection and choose one queue type.'
        />
      ) : (
        <>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='rounded-[10px] border border-[#e3e3e3] bg-white p-4'>
              <span className='block text-[11px] font-black uppercase tracking-[0.08em] text-[#999999]'>Batch type</span>
              <strong className='mt-2 block text-[20px] text-[#111111]'>{batchType === 'Subscribe' ? 'Subscriptions' : 'Redemptions'}</strong>
            </div>
            <div className='rounded-[10px] border border-[#e3e3e3] bg-white p-4'>
              <span className='block text-[11px] font-black uppercase tracking-[0.08em] text-[#999999]'>
                {reopenedFromOfframp ? 'Off-ramped value' : 'Selected for batch'}
              </span>
              <strong className='mt-2 block text-[20px] text-[#111111]'>
                {selectedBatchRows.length} request{selectedBatchRows.length === 1 ? '' : 's'}
              </strong>
              <span className='mt-1 block text-[12px] text-[#777777]'>{toAmount(selectedBatchValue, tokens.stablecoin)}</span>
            </div>
          </div>

          {selectedRows.some((row) => rawBigInt(row.nettedAmountRaw) > 0n) ? (
            <div className='rounded-[10px] border border-[#e4e4e4] bg-[#f5f5f5] px-4 py-3 text-[13px] leading-5 text-[#555555]'>
              Partially processed requests cannot enter a new batch. Refresh the queue and select unprocessed requests.
            </div>
          ) : null}
          {!reopenedFromOfframp ? (
            <WorkflowStep
              number='1'
              title='Create, add, and seal the batch'
              detail={`Open the ${batchLabel} snapshot, add the selected requests, and seal it in one transaction.`}
            >
              {!snapshotReady ? (
                <BlockedSettlementCard
                  title='Select pending requests first'
                  detail={`Choose at least one pending ${batchLabel} with a proposal account before opening the snapshot.`}
                />
              ) : (
                <div className='grid gap-4'>
                  {batchCreateConfirmed ? (
                    <div
                      role='status'
                      className='flex items-start gap-3 rounded-[10px] border border-emerald-100 bg-emerald-50 px-4 py-3 text-[13px] leading-5 text-emerald-900'
                    >
                      <CheckCircle2 size={17} className='mt-0.5 shrink-0' aria-hidden='true' />
                      <div>
                        <strong className='font-semibold'>Batch transaction confirmed.</strong>
                        <p className='m-0 mt-1'>
                          Create, add, and seal completed on-chain. The sealed requests are locked and cannot be added to another batch or cancelled.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <>
                      {batchType === 'Subscribe' && cleanSubscriptions.length ? (
                        <details className='group rounded-[10px] border border-[#f0d9d5] bg-[#fffaf8]'>
                          <summary className='flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 [&::-webkit-details-marker]:hidden'>
                            <span className='flex min-w-0 items-center gap-3'>
                              <span className='grid size-8 shrink-0 place-items-center rounded-full bg-[#ffe7e1] text-[#b44436]'>
                                <AlertTriangle size={16} aria-hidden='true' />
                              </span>
                              <span className='min-w-0'>
                                <strong className='block truncate text-[14px] font-semibold text-[#222222]'>Need to return an investment instead?</strong>
                                <span className='mt-0.5 block truncate text-[12px] text-[#777777]'>
                                  {cleanSubscriptions.length} pending subscription{cleanSubscriptions.length === 1 ? '' : 's'} available for refund
                                </span>
                              </span>
                            </span>
                            <ChevronDown size={17} className='shrink-0 text-[#777777] transition group-open:rotate-180' aria-hidden='true' />
                          </summary>
                          <div className='grid gap-3 border-t border-[#f0d9d5] p-4'>
                            <p className='m-0 text-[12px] leading-5 text-[#777777]'>
                              Refunds are available only for unprocessed requests that have not joined a batch.
                            </p>
                            <div className='grid gap-3'>
                              {cleanSubscriptions.map((row) => (
                                <RejectInvestmentAction
                                  key={`reject-investment-${settlementRowKey(row)}`}
                                  curator={curator}
                                  isSubmitting={isSubmitting}
                                  row={row}
                                  onConfirmed={() => {
                                    setRejectedSubscriptionKeys((current) => {
                                      const next = new Set(current);
                                      next.add(settlementRowKey(row));
                                      return next;
                                    });
                                    onChainConfirmed?.();
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        </details>
                      ) : null}
                      <SettlementActionCard
                        curator={curator}
                        instructionName={batchType === 'Subscribe' ? 'create_deposit_snapshot' : 'create_redemption_snapshot'}
                        operation={batchType === 'Subscribe' ? 'create-and-add-deposit-snapshot' : 'create-and-add-redemption-snapshot'}
                        title='Create, add, and seal snapshot'
                        description={`One transaction opens the snapshot, adds the selected ${batchLabel}, and seals the batch atomically.`}
                        isSubmitting={isSubmitting}
                        onConfirmed={handleBatchCreated}
                        simulationInput={batchLifecycleInput}
                      />
                    </>
                  )}
                </div>
              )}
            </WorkflowStep>
          ) : null}

          <WorkflowStep
            number='2'
            title={
              batchType === 'Subscribe'
                ? reopenedFromOfframp
                  ? externalHandoffPending
                    ? 'Complete the off-ramp handoff'
                    : `Enter ${tokens.vtoken} allocations`
                  : `Continue to ${tokens.stablecoin} off-ramp`
                : 'Price the batch'
            }
            detail={
              batchType === 'Subscribe'
                ? reopenedFromOfframp
                  ? externalHandoffPending
                    ? 'Enter the remaining transfer records for this sealed batch before minting.'
                    : `Enter each investor’s ${tokens.vtoken} amount. Send each mint for approval, then close the batch once all mints confirm.`
                  : `The batch is sealed. Continue in ${tokens.stablecoin} off-ramp before entering mint amounts.`
                : 'Publish the NAV and lock the batch totals.'
            }
            collapsible
            open={offrampStepOpen}
          >
            {!snapshotReady ? (
              <BlockedSettlementCard title='Create the snapshot first' detail='Confirm the batch snapshot ID above before adding requests.' />
            ) : !batchCreateConfirmed ? (
              <BlockedSettlementCard title='Finish step 1 first' detail='Create, add, and seal the selected requests in the batch transaction.' />
            ) : (
              <div className='grid gap-4'>
                {batchType === 'Subscribe' && externalHandoffPending && batchSealConfirmed ? (
                  reopenedFromOfframp ? (
                    <InlineExternalHandoff rows={selectedSubscriptions} tokens={tokens} />
                  ) : (
                    <div className='flex flex-col gap-3 rounded-[10px] border border-[#e4e4e4] bg-[#f8f8f8] p-4 sm:flex-row sm:items-center sm:justify-between'>
                      <div>
                        <span className='block text-[10px] font-black uppercase tracking-[0.1em] text-[#666666]'>Next step</span>
                        <strong className='mt-1 block text-[15px] font-semibold text-[#111111]'>Review the remaining {tokens.stablecoin} in Off-ramp</strong>
                        <p className='m-0 mt-1 text-[12px] leading-5 text-[#666666]'>
                          After the seal confirms, the remaining subscription amount appears in Treasury management.
                        </p>
                      </div>
                      <Link
                        to='/curator/management#offramp-kickoff'
                        className='inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-[8px] border border-[#171717] bg-white px-3 text-[12px] font-semibold text-[#171717] hover:bg-[#171717] hover:text-white'
                      >
                        Open {tokens.stablecoin} off-ramp
                        <ExternalLink size={14} aria-hidden='true' />
                      </Link>
                    </div>
                  )
                ) : batchType === 'Subscribe' && externalHandoffPending ? (
                  <BlockedSettlementCard
                    title='Finish the batch transaction before off-ramp'
                    detail={`Once create, add, and seal confirm together, the remaining subscription amount will appear in ${tokens.stablecoin} off-ramp.`}
                  />
                ) : (
                  <>
                    {!isSubscriptionBatch ? (
                      <>
                        <div className='border-t border-[#eeeeee] pt-4'>
                          <strong className='block text-[14px] font-semibold text-[#222222]'>Publish the NAV</strong>
                          <span className='mt-1 block text-[12px] leading-5 text-[#777777]'>Use the NAV for this batch, then lock its totals on-chain.</span>
                        </div>

                        {externalHandoffPending ? (
                          <BlockedSettlementCard
                            title='Complete the external handoff first'
                            detail='This demo has an off-ramp waiting on OpenPayd, SPC cash, and JPM loan-note trade confirmations. Complete them in Treasury management before pricing this cycle.'
                          />
                        ) : (
                          <div className='grid gap-3 rounded-[10px] border border-[#dedede] bg-white p-4'>
                            <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
                              <div>
                                <div className='flex flex-wrap items-center gap-2'>
                                  <span className='text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>
                                    {liveOraclePrice ? 'Live oracle price' : localOracleDemo ? 'NAV publication' : 'Batch NAV'}
                                  </span>
                                  {liveOraclePrice ? (
                                    <span className='rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-semibold text-emerald-700'>On-chain feed</span>
                                  ) : localOracleDemo ? (
                                    <span className='rounded-full bg-blue-100 px-2 py-1 text-[10px] font-semibold text-blue-700'>Local demo</span>
                                  ) : null}
                                </div>
                                <p className='m-0 mt-1 text-[12px] leading-5 text-[#777777]'>
                                  {liveOraclePrice
                                    ? `Settlement reads the vault's pinned oracle feeds. Current ratio: ${formatRawAmount(BigInt(liveOraclePrice.priceRaw))} ${tokens.stablecoin} per ${tokens.vtoken}.`
                                    : localOracleDemo
                                      ? 'Enter the confirmed NAV for this settlement. The value is used directly for the batch calculation.'
                                      : 'Use one locked price for this settlement cycle.'}
                                </p>
                              </div>
                              <span
                                className={`inline-flex h-8 items-center justify-center rounded-full px-3 text-[12px] font-semibold ${navReady ? 'bg-emerald-100 text-emerald-700' : 'bg-[#f3f3f3] text-[#555555]'}`}
                              >
                                {navReady ? <CheckCircle2 size={14} className='mr-1.5' aria-hidden='true' /> : null}
                                {navReady ? 'Ready to price' : 'NAV required'}
                              </span>
                            </div>
                            <div className='flex flex-col gap-2 sm:flex-row sm:items-center'>
                              <input
                                value={lockedNav}
                                onChange={(event) => {
                                  setLockedNav(event.currentTarget.value);
                                }}
                                inputMode='decimal'
                                aria-label={localOracleDemo ? 'NAV publication price' : 'Batch NAV'}
                                aria-invalid={Boolean(lockedNav) && !navReady}
                                className='h-10 min-w-0 flex-1 rounded-[8px] border border-[#dddddd] bg-white px-3 text-[13px] text-[#111111] outline-none focus:border-[#ff5637] focus:ring-2 focus:ring-[#ff5637]/20'
                                placeholder='1.000000'
                              />
                            </div>
                            {liveOraclePriceState === 'loading' ? <p className='m-0 text-[11px] text-[#888888]'>Reading the vault oracle feeds…</p> : null}
                            {liveOraclePriceState === 'unavailable' ? (
                              <p className='m-0 text-[11px] text-[#b44436]'>The live oracle feeds could not be read; enter the confirmed price manually.</p>
                            ) : null}
                          </div>
                        )}

                        {!externalHandoffPending && !navReady ? (
                          <BlockedSettlementCard title='Enter a valid NAV before locking totals' detail='Add the batch NAV above before continuing.' />
                        ) : null}
                      </>
                    ) : null}

                    {!externalHandoffPending && isSubscriptionBatch ? (
                      <div className='grid gap-3 rounded-[10px] border border-[#dedede] bg-white p-4'>
                        <div>
                          <span className='block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>Mint amounts</span>
                        </div>
                        <div className='grid gap-3 rounded-[10px] border border-[#e4e4e4] bg-[#fbfbfb] p-3'>
                          <div className='grid gap-2'>
                            {investorAllocations.map(({ key, row, raw, valid, settled }) => {
                              const inputValue = settled ? (raw ? formatRawAmount(rawBigInt(raw)) : '') : (allocationInputs[key] ?? '');
                              const signing = signingAllocationKeys.has(key);
                              const inputId = `epic-allocation-${key}`;
                              return (
                                <div
                                  key={key}
                                  className='grid gap-3 rounded-[8px] border border-[#e8e8e8] bg-white p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)] sm:items-center'
                                >
                                  <span className='min-w-0'>
                                    <span className='block truncate text-[12px] font-semibold text-[#222222]'>{row.investor || 'Unknown investor'}</span>
                                    <span className='mt-1 block truncate font-mono text-[10px] text-[#888888]'>
                                      Proposal {shortValue(row.proposalAccount || row.id)}
                                    </span>
                                  </span>
                                  <div className='grid gap-1'>
                                    <label htmlFor={inputId} className='text-[10px] font-semibold uppercase tracking-[0.08em] text-[#777777]'>
                                      {settled ? `${tokens.vtoken} minted` : `${tokens.vtoken} to mint`}
                                    </label>
                                    <div className='flex flex-wrap items-start gap-2'>
                                      <input
                                        id={inputId}
                                        value={inputValue}
                                        onChange={(event) => {
                                          const value = event.currentTarget.value;
                                          setAllocationInputs((current) => ({ ...current, [key]: value }));
                                        }}
                                        inputMode='decimal'
                                        disabled={settled || signing || batchClosed}
                                        aria-label={`${tokens.vtoken} to mint for ${row.investor || row.id}`}
                                        aria-invalid={Boolean(inputValue) && !valid}
                                        placeholder={settled ? 'Not indexed' : '0.000000'}
                                        className={`h-9 w-full min-w-0 flex-1 rounded-[7px] border bg-white px-3 text-[13px] font-medium text-[#111111] outline-none focus:ring-2 ${valid || !inputValue ? 'border-[#dddddd] focus:border-[#ff5637] focus:ring-[#ff5637]/20' : 'border-[#b44436] focus:border-[#b44436] focus:ring-[#b44436]/20'}`}
                                      />
                                      {settled ? (
                                        <span className='inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[7px] bg-emerald-100 px-3 text-[11px] font-semibold text-emerald-700'>
                                          <CheckCircle2 size={14} aria-hidden='true' />
                                          Confirmed
                                        </span>
                                      ) : settlementActionsReady ? (
                                        <div className='contents'>
                                          <SettlementActionCard
                                            curator={curator}
                                            instructionName='settle_investment'
                                            operation='settle-investment'
                                            inline
                                            submitDisabled={!inputValue.trim() || !valid || signing}
                                            onBusyChange={(busy) => setAllocationBusy(key, busy)}
                                            submitConfirmation={{
                                              title: `Confirm ${tokens.vtoken} mint`,
                                              children: (
                                                <TransactionReviewSummary
                                                  amount={`${formatRawAmount(rawBigInt(raw))} ${tokens.vtoken}`}
                                                  amountLabel={`${tokens.vtoken} to mint`}
                                                  destination={row.investor}
                                                  destinationLabel='Investor wallet'
                                                  details={[{ label: 'Proposal', value: row.proposalAccount || row.id }]}
                                                />
                                              ),
                                            }}
                                            isSubmitting={isSubmitting}
                                            onConfirmed={() =>
                                              setSettledSubscriptionKeys((current) => {
                                                const next = new Set(current);
                                                next.add(key);
                                                return next;
                                              })
                                            }
                                            simulationInput={{
                                              snapshotId: snapshotId.trim(),
                                              investorAddress: row.investor || undefined,
                                              argOverrides: { investor_vtokens: raw },
                                              accountOverrides: {
                                                proposal: row.proposalAccount ?? '',
                                                deposit_snapshot: row.depositSnapshotAccount ?? subscriptionSnapshotAddress,
                                              },
                                            }}
                                          />
                                        </div>
                                      ) : null}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                          {!allocationsReady ? (
                            <p className='m-0 text-[11px] leading-5 text-[#b44436]'>
                              Enter a positive {tokens.vtoken} amount with up to 6 decimal places for every investor before minting.
                            </p>
                          ) : null}
                          {draftSaveFailed ? (
                            <p role='status' className='m-0 text-[11px] text-[#b44436]'>
                              Draft amounts could not be saved in this tab.
                            </p>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {!externalHandoffPending && isSubscriptionBatch ? (
                      !batchReady ? (
                        <BlockedSettlementCard
                          title='Finish the settlement inputs before minting'
                          detail={`Enter the ${tokens.vtoken} amount for every investor before continuing.`}
                        />
                      ) : (
                        <div className='grid gap-4'>
                          {allSubscriptionsSettled ? (
                            <>
                              <div className='border-t border-[#eeeeee] pt-4'>
                                <strong className='block text-[14px] font-semibold text-[#222222]'>Close the batch</strong>
                                <span className='mt-1 block text-[12px] leading-5 text-[#777777]'>All investor mints are confirmed.</span>
                              </div>
                              {batchClosed ? (
                                <div
                                  role='status'
                                  className='flex items-start gap-3 rounded-[10px] border border-emerald-100 bg-emerald-50 px-4 py-3 text-[13px] leading-5 text-emerald-900'
                                >
                                  <CheckCircle2 size={17} className='mt-0.5 shrink-0' aria-hidden='true' />
                                  <div>
                                    <strong className='font-semibold'>Batch closed.</strong>
                                    <p className='m-0 mt-1'>All mints are confirmed and the batch is closed on-chain.</p>
                                  </div>
                                </div>
                              ) : (
                                <SettlementActionCard
                                  curator={curator}
                                  instructionName='discard_deposit_snapshot'
                                  operation='discard-deposit-snapshot'
                                  title='Close batch'
                                  description='Close the completed subscription snapshot.'
                                  isSubmitting={isSubmitting}
                                  onConfirmed={() => {
                                    setCloseConfirmed(true);
                                    window.setTimeout(() => onChainConfirmed?.(), 1000);
                                  }}
                                  simulationInput={batchSnapshotInput}
                                />
                              )}
                            </>
                          ) : (
                            <p className='m-0 text-[11px] leading-5 text-[#777777]'>Close the batch after all investor mints confirm.</p>
                          )}
                        </div>
                      )
                    ) : null}

                    {!externalHandoffPending && navReady && !isSubscriptionBatch ? (
                      <SettlementActionCard
                        curator={curator}
                        instructionName='set_redemption_snapshot_totals'
                        operation='price-redemption-snapshot'
                        title='Lock batch totals'
                        description={`Set the total ${tokens.stablecoin} to pay for this batch.`}
                        isSubmitting={isSubmitting}
                        simulationInput={batchLifecycleInput}
                      />
                    ) : null}
                  </>
                )}
              </div>
            )}
          </WorkflowStep>

          {!isSubscriptionBatch ? (
            <WorkflowStep number='3' title='Settle the batch' detail='Pay each investor after the batch is priced.' collapsible>
              {!batchReady ? (
                <BlockedSettlementCard
                  title='Finish the settlement inputs before settling'
                  detail='Complete the snapshot, NAV, and batch totals before settling.'
                />
              ) : (
                <div className='grid gap-4'>
                  <div className='flex items-start gap-3 rounded-[10px] border border-emerald-100 bg-emerald-50 px-4 py-3 text-[12px] leading-5 text-emerald-900'>
                    <CheckCircle2 size={16} className='mt-0.5 shrink-0' aria-hidden='true' />
                    <p className='m-0'>
                      <strong>Ready.</strong> Settle each investor, then close the cycle.
                    </p>
                  </div>

                  <div className='grid gap-3'>
                    {cleanBatchRows
                      .filter((row) => row.status !== 'Settled')
                      .map((row) => (
                        <SettlementActionCard
                          key={`redemption-settle-${settlementRowKey(row)}`}
                          curator={curator}
                          instructionName='settle_from_snapshot'
                          operation='settle-redemption-snapshot'
                          title={`Pay redemption ${shortValue(row.proposalAccount || row.id)}`}
                          description={`Pay the investor and burn escrowed ${tokens.vtoken}.`}
                          isSubmitting={isSubmitting}
                          simulationInput={{
                            snapshotId: snapshotId.trim(),
                            accountOverrides: {
                              proposal: row.proposalAccount ?? '',
                              investor: row.investor,
                              investor_stablecoin: deriveInvestorTokenAccount(row.investor, liveConfig?.stablecoinMint),
                            },
                          }}
                        />
                      ))}
                  </div>

                  <div className='border-t border-[#eeeeee] pt-4'>
                    <strong className='block text-[14px] font-semibold text-[#222222]'>Close the cycle</strong>
                  </div>
                  {redemptionBatchFinalized ? (
                    <div
                      role='status'
                      className='flex items-start gap-3 rounded-[10px] border border-emerald-100 bg-emerald-50 px-4 py-3 text-[13px] leading-5 text-emerald-900'
                    >
                      <CheckCircle2 size={17} className='mt-0.5 shrink-0' aria-hidden='true' />
                      <div>
                        <strong className='font-semibold'>Batch finalized.</strong>
                        <p className='m-0 mt-1'>The completed redemption snapshot was finalized on-chain. This operation cannot be submitted again.</p>
                      </div>
                    </div>
                  ) : (
                    <SettlementActionCard
                      curator={curator}
                      instructionName='finalize_redemption_snapshot'
                      operation='finalize-redemption-snapshot'
                      title='Finalize snapshot'
                      description={`Close the completed ${batchSnapshotLabel} snapshot and release its rent.`}
                      isSubmitting={isSubmitting}
                      onConfirmed={() => {
                        setRedemptionBatchFinalized(true);
                        onChainConfirmed?.();
                      }}
                      simulationInput={batchSnapshotInput}
                    />
                  )}
                </div>
              )}
            </WorkflowStep>
          ) : null}
        </>
      )}
    </section>
  );
}
