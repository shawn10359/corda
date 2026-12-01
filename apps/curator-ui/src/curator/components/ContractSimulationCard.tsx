import { Form, useMatches } from 'react-router';
import { AlertTriangle, ChevronDown, Send } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { buildCuratorOperationSimulation, type BuildSimulationInput } from '../../chain/contracts/operationReview';
import { getTemplateForInstruction } from '../../chain/contracts/catalog';
import type { CuratorContractSimulation, CuratorState, Session } from '../../app/types';
import PrivyTransactionPanel, { type SubmitConfirmation, type TransactionConfirmation } from './PrivyTransactionPanel';
import { resultForThisReview } from './reviewResult';

function StatusDot({ status }: { status: CuratorContractSimulation['status'] | string }) {
  const ready = status === 'ready' || status === 'accepted' || status === 'initialized';
  const labels: Record<string, string> = {
    accepted: 'Accepted',
    blocked: 'Blocked',
    error: 'Error',
    offline: 'Local only',
    ready: 'Ready',
    warning: 'Needs review',
  };

  return (
    <span
      className={`inline-flex h-7 items-center gap-2 rounded-full px-3 text-[12px] font-semibold ${
        ready ? 'bg-emerald-100 text-emerald-700' : status === 'blocked' || status === 'error' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'
      }`}
    >
      <span className={`size-2 rounded-full ${ready ? 'bg-emerald-500' : status === 'blocked' || status === 'error' ? 'bg-red-500' : 'bg-amber-500'}`} />
      {labels[status] ?? status}
    </span>
  );
}

function routeSession(data: unknown): Session | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const value = (data as { session?: Session }).session;
  return value?.walletAddress !== undefined ? value : undefined;
}

export default function ContractSimulationCard({
  curator,
  instructionName,
  operation,
  title,
  description,
  isSubmitting,
  simple = false,
  inline = false,
  submitDisabled = false,
  submitConfirmation,
  hidePrepareWhenReady = false,
  hidePrepareAction = false,
  onConfirmed,
  onBusyChange,
  submitLabel,
  simulationInput,
}: {
  curator: CuratorState;
  instructionName: string;
  operation?: string;
  title?: string;
  description?: string;
  isSubmitting: boolean;
  simple?: boolean;
  inline?: boolean;
  submitDisabled?: boolean;
  submitConfirmation?: SubmitConfirmation;
  hidePrepareWhenReady?: boolean;
  hidePrepareAction?: boolean;
  onConfirmed?: (confirmation: TransactionConfirmation) => void;
  onBusyChange?: (busy: boolean) => void;
  submitLabel?: string;
  simulationInput?: Pick<
    BuildSimulationInput,
    'accountOverrides' | 'argOverrides' | 'amountAtomic' | 'investorAddress' | 'proposalId' | 'snapshotId' | 'batchProposalAddresses'
  >;
}) {
  const matches = useMatches();
  const session = [...matches]
    .reverse()
    .map((match) => routeSession(match.data))
    .find(Boolean);
  const [liveWalletAddress, setLiveWalletAddress] = useState('');
  const [showTransactionPanel, setShowTransactionPanel] = useState(false);
  const curatorAddress = liveWalletAddress || session?.walletAddress;
  const argOverridesJson = simulationInput?.argOverrides ? JSON.stringify(simulationInput.argOverrides) : '';
  const accountOverridesJson = simulationInput?.accountOverrides ? JSON.stringify(simulationInput.accountOverrides) : '';
  const batchProposalAddressesJson = simulationInput?.batchProposalAddresses ? JSON.stringify(simulationInput.batchProposalAddresses) : '';
  const investorAddress = simulationInput?.investorAddress;
  const proposalId = simulationInput?.proposalId;
  const snapshotId = simulationInput?.snapshotId;
  const amountAtomic = simulationInput?.amountAtomic;
  const simulation = useMemo(() => {
    const template = getTemplateForInstruction(instructionName);
    return buildCuratorOperationSimulation({
      argOverrides: argOverridesJson ? JSON.parse(argOverridesJson) : undefined,
      accountOverrides: accountOverridesJson ? JSON.parse(accountOverridesJson) : undefined,
      investorAddress,
      proposalId,
      snapshotId,
      amountAtomic,
      batchProposalAddresses: batchProposalAddressesJson ? JSON.parse(batchProposalAddressesJson) : undefined,
      instructionName,
      operation: operation || template?.id,
      curatorAddress,
      vaultConfig: curator.contract.vaultConfig,
    });
  }, [
    accountOverridesJson,
    amountAtomic,
    argOverridesJson,
    batchProposalAddressesJson,
    curator.contract.vaultConfig,
    curatorAddress,
    instructionName,
    investorAddress,
    operation,
    proposalId,
    snapshotId,
  ]);
  // `showTransactionPanel` is set when a check is submitted here, so it is also what
  // tells a result produced by this card from one left behind by an earlier review.
  const lastResult = resultForThisReview(curator.contract.lastSimulation, { instructionName, operation: simulation.operation }, showTransactionPanel);
  const isBatchCreateOperation = simulation.operation === 'create-and-add-deposit-snapshot' || simulation.operation === 'create-and-add-redemption-snapshot';
  const inputSummary = `${simulation.args.length} input${simulation.args.length === 1 ? '' : 's'}`;

  if (inline) {
    return (
      <PrivyTransactionPanel
        onWalletAddressChange={setLiveWalletAddress}
        onConfirmed={onConfirmed}
        onBusyChange={onBusyChange}
        sessionWalletAddress={session?.walletAddress ?? ''}
        simulation={simulation}
        simplified
        submitDisabled={submitDisabled || isSubmitting}
        submitConfirmation={submitConfirmation}
        submitLabel={submitLabel}
        syncSession={false}
        variant='inline'
      />
    );
  }

  return (
    <article className='rounded-[12px] border border-[#d6d6d6] bg-[#fbfbfb] p-4'>
      <div className='grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start'>
        <div className='min-w-0'>
          <div className='flex flex-wrap items-center gap-2'>
            <h3 className='m-0 text-[16px] font-semibold text-[#111111]'>{title ?? simulation.label}</h3>
            {!hidePrepareAction ? <StatusDot status={simulation.status} /> : null}
            {!hidePrepareAction && lastResult?.backendStatus ? <StatusDot status={lastResult.backendStatus} /> : null}
          </div>
          {description ? <p className='m-0 mt-2 max-w-4xl text-[13px] leading-5 text-[#666666]'>{description}</p> : null}
          {isBatchCreateOperation ? (
            <div className='mt-3 flex flex-wrap items-center gap-2 rounded-[8px] border border-[#eeeeee] bg-white px-3 py-2 text-[11px] text-[#555555]'>
              <span className='rounded-full bg-[#111111] px-2.5 py-1 font-semibold text-white'>1 transaction</span>
              <span className='inline-flex items-center gap-1.5'>
                <span className='grid size-5 place-items-center rounded-full bg-[#eeeeee] text-[10px] font-bold text-[#555555]'>1</span> Create snapshot
              </span>
              <span aria-hidden='true' className='text-[#aaaaaa]'>
                →
              </span>
              <span className='inline-flex items-center gap-1.5'>
                <span className='grid size-5 place-items-center rounded-full bg-[#eeeeee] text-[10px] font-bold text-[#555555]'>2</span> Add requests
              </span>
              <span aria-hidden='true' className='text-[#aaaaaa]'>
                →
              </span>
              <span className='inline-flex items-center gap-1.5'>
                <span className='grid size-5 place-items-center rounded-full bg-[#eeeeee] text-[10px] font-bold text-[#555555]'>3</span> Seal batch
              </span>
            </div>
          ) : null}
          {simulation.warnings.length ? (
            <div className='mt-3 flex items-center gap-2 rounded-[8px] bg-[#fff8e5] px-3 py-2 text-[12px] font-semibold text-[#725000]'>
              <AlertTriangle size={15} className='shrink-0' aria-hidden='true' />
              <span>{simulation.warnings[0]}</span>
            </div>
          ) : null}
          {lastResult?.backendMessage ? <p className='m-0 mt-2 text-[12px] leading-5 text-[#777777]'>{lastResult.backendMessage}</p> : null}

          {!simple ? (
            <details className='group mt-3 rounded-[8px] border border-[#eeeeee] bg-white'>
              <summary className='flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-[12px] font-semibold text-[#555555] [&::-webkit-details-marker]:hidden'>
                <span>
                  Technical details
                  <span className='ml-2 font-normal text-[#999999]'>
                    {simulation.accounts.length} accounts · {inputSummary}
                  </span>
                </span>
                <ChevronDown size={15} className='shrink-0 text-[#999999] transition group-open:rotate-180' aria-hidden='true' />
              </summary>
              <div className='grid gap-3 border-t border-[#eeeeee] p-3 text-[12px] text-[#666666]'>
                <div className='grid gap-2 sm:grid-cols-3'>
                  <span>
                    <strong className='text-[#111111]'>Accounts:</strong> {simulation.accounts.length}
                  </span>
                  <span>
                    <strong className='text-[#111111]'>Inputs:</strong> {simulation.args.length}
                  </span>
                  <span>
                    <strong className='text-[#111111]'>Discriminator:</strong> {simulation.discriminator.join(', ') || 'missing'}
                  </span>
                </div>
                <div className='flex flex-wrap gap-2'>
                  {simulation.authorization.approvals.map((approval) => (
                    <span
                      key={`${approval.role}-${approval.wallet}`}
                      className='inline-flex h-7 max-w-full items-center rounded-full bg-[#eeeeee] px-3 text-[12px] font-semibold text-[#555555]'
                    >
                      <span className='truncate'>{approval.role}</span>
                    </span>
                  ))}
                </div>
                {simulation.warnings.length > 1 ? (
                  <div className='grid gap-1 rounded-[8px] bg-[#fff8e5] px-3 py-2 text-[#725000]'>
                    {simulation.warnings.map((warning) => (
                      <span key={warning}>{warning}</span>
                    ))}
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>

        {!hidePrepareAction && (!hidePrepareWhenReady || !showTransactionPanel) ? (
          <div className='flex flex-wrap gap-2 lg:justify-end'>
            <Form method='post' onSubmit={() => setShowTransactionPanel(true)}>
              <input type='hidden' name='_intent' value='simulate-contract-operation' />
              <input type='hidden' name='operation' value={operation ?? getTemplateForInstruction(instructionName)?.id ?? 'generic-idl'} />
              <input type='hidden' name='instructionName' value={instructionName} />
              <input type='hidden' name='curatorAddress' value={curatorAddress ?? ''} />
              {simulationInput?.investorAddress ? <input type='hidden' name='investorAddress' value={simulationInput.investorAddress} /> : null}
              {simulationInput?.proposalId ? <input type='hidden' name='proposalId' value={simulationInput.proposalId} /> : null}
              {simulationInput?.snapshotId ? <input type='hidden' name='snapshotId' value={simulationInput.snapshotId} /> : null}
              {simulationInput?.amountAtomic ? <input type='hidden' name='amountAtomic' value={simulationInput.amountAtomic} /> : null}
              {argOverridesJson ? <input type='hidden' name='argOverridesJson' value={argOverridesJson} /> : null}
              {accountOverridesJson ? <input type='hidden' name='accountOverridesJson' value={accountOverridesJson} /> : null}
              {batchProposalAddressesJson ? <input type='hidden' name='batchProposalAddressesJson' value={batchProposalAddressesJson} /> : null}
              <Button type='submit' disabled={isSubmitting} className='h-10 rounded-[8px] bg-[#ff5637] px-4 text-[13px] font-semibold hover:bg-[#ed3d2d]'>
                <Send size={15} aria-hidden='true' />
                {simple ? 'Prepare' : 'Check'}
              </Button>
            </Form>
          </div>
        ) : null}
      </div>
      {/*
       * Some review flows intentionally skip the separate "Prepare" step.
       * Those flows still need the live signer panel immediately available;
       * hiding the prepare action must not hide the DFNS/Privy submit button.
       */}
      {!simple || showTransactionPanel || lastResult || hidePrepareAction ? (
        <PrivyTransactionPanel
          onWalletAddressChange={setLiveWalletAddress}
          onConfirmed={onConfirmed}
          onBusyChange={onBusyChange}
          sessionWalletAddress={session?.walletAddress ?? ''}
          simulation={simulation}
          simplified={simple}
          submitDisabled={submitDisabled || isSubmitting}
          submitConfirmation={submitConfirmation}
          submitLabel={submitLabel}
          syncSession={false}
          variant='compact'
        />
      ) : null}
    </article>
  );
}
