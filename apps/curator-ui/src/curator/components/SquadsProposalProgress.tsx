import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, XCircle } from 'lucide-react';

import { fetchSquadsProposalStage } from '../../chain/transactionClient';
import type { SquadsProposalRef, SquadsProposalStage } from '../../chain/squadsProposal';
import SolanaAddressLink from './SolanaAddressLink';
import { stageStates, statusChipClass, statusChipLabel, type EntryState } from './squadsProposalView';

/**
 * How far a multisig-routed operation has got: proposed, approved, executed.
 *
 * Signing here opens a proposal; it does not perform the operation. Approving and
 * executing happen in the Squads app, by different people — without this an operator
 * sees a confirmed transaction and reasonably concludes the work is done.
 *
 * The stage is fetched from the API rather than remembered, so it reads the same on a
 * page that never opened the proposal as on the one that did.
 */
export function SquadsProposalProgress({ proposal }: { proposal: SquadsProposalRef }) {
  const [stage, setStage] = useState<SquadsProposalStage | null>(null);
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setStage(null);
    setError('');
    setWaiting(true);

    const read = async () => {
      try {
        const next = await fetchSquadsProposalStage(proposal.multisig, proposal.transactionIndex);
        if (cancelled) return;
        setStage(next);
        setError('');
        // Null is the indexer not having caught up yet, which is a wait, not a
        // failure — so the poll keeps running rather than reporting anything.
        setWaiting(next === null);
      } catch (readError) {
        if (cancelled) return;
        setError(readError instanceof Error ? readError.message : 'Could not read the proposal status.');
      }
    };

    void read();
    // Approvals arrive on human time, so this polls slowly. It stops once the
    // proposal reaches a stage nothing else can move it from.
    const timer = window.setInterval(() => {
      if (!cancelled) void read();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [proposal.multisig, proposal.transactionIndex]);

  const stages = stageStates(proposal, stage);

  return (
    <section className='grid gap-3 rounded-[10px] border border-[#eeeeee] bg-white p-3' aria-live='polite'>
      <div className='flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between'>
        <div>
          <h3 className='m-0 text-[13px] font-semibold text-[#111111]'>Multisig approval</h3>
          <p className='m-0 mt-1 text-[12px] leading-4 text-[#777777]'>
            This operation was proposed to the multisig. It executes once members approve it in the Squads app — signing here did not carry it out.
          </p>
        </div>
        <span className={`w-fit rounded-full px-3 py-1 text-[11px] font-semibold ${statusChipClass(stage?.status)}`}>{statusChipLabel(stage, waiting)}</span>
      </div>

      <ol className='grid gap-2'>
        {stages.map((entry, index) => (
          <li key={entry.label} className={`flex items-start gap-3 rounded-[8px] border px-3 py-2 ${entryClass(entry.state)}`}>
            <span className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold ${markerClass(entry.state)}`}>
              {entry.state === 'done' ? (
                <CheckCircle2 size={14} aria-hidden='true' />
              ) : entry.state === 'abandoned' ? (
                <XCircle size={14} aria-hidden='true' />
              ) : entry.state === 'active' ? (
                <Loader2 size={13} className='animate-spin' aria-hidden='true' />
              ) : (
                index + 1
              )}
            </span>
            <span className='min-w-0'>
              <strong className='block text-[12px] font-semibold text-[#111111]'>
                {index + 1}. {entry.label}
              </strong>
              <span className='mt-0.5 block text-[11px] text-[#777777]'>{entry.detail}</span>
            </span>
          </li>
        ))}
      </ol>

      <dl className='grid gap-1 text-[11px] text-[#777777]'>
        <div className='flex flex-wrap items-baseline gap-2'>
          <dt className='font-semibold text-[#555555]'>Proposal</dt>
          <dd className='m-0'>
            <SolanaAddressLink address={proposal.proposal} className='font-mono'>
              {shorten(proposal.proposal)}
            </SolanaAddressLink>
          </dd>
        </div>
        <div className='flex flex-wrap items-baseline gap-2'>
          <dt className='font-semibold text-[#555555]'>Multisig</dt>
          <dd className='m-0'>
            <SolanaAddressLink address={proposal.multisig} className='font-mono'>
              {shorten(proposal.multisig)}
            </SolanaAddressLink>
          </dd>
          <dt className='font-semibold text-[#555555]'>Transaction index</dt>
          <dd className='m-0 font-mono'>{proposal.transactionIndex}</dd>
        </div>
      </dl>

      {stage && !stage.onChain ? (
        <p className='m-0 text-[11px] text-[#999999]'>
          The proposal account could not be read just now, so this is the last state the indexer recorded rather than the chain's own answer.
        </p>
      ) : null}

      {error ? (
        <p className='m-0 flex items-start gap-2 text-[11px] text-red-800'>
          <AlertCircle size={13} className='mt-0.5 shrink-0' aria-hidden='true' />
          {error} The proposal is unaffected — this is only the status read.
        </p>
      ) : null}
    </section>
  );
}

const POLL_INTERVAL_MS = 15_000;

function entryClass(state: EntryState): string {
  switch (state) {
    case 'done':
      return 'border-emerald-200 bg-emerald-50';
    case 'active':
      return 'border-blue-200 bg-blue-50';
    case 'abandoned':
      return 'border-red-200 bg-red-50';
    default:
      return 'border-[#eeeeee] bg-[#fbfbfb]';
  }
}

function markerClass(state: EntryState): string {
  switch (state) {
    case 'done':
      return 'bg-emerald-600 text-white';
    case 'active':
      return 'bg-blue-600 text-white';
    case 'abandoned':
      return 'bg-red-600 text-white';
    default:
      return 'bg-[#eeeeee] text-[#555555]';
  }
}

function shorten(value: string): string {
  return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
}

export default SquadsProposalProgress;
