import type { SquadsProposalRef, SquadsProposalStage } from '../../chain/squadsProposal';

/**
 * What the proposal panel shows, decided apart from how it is drawn.
 *
 * Separated so the states a page can be in are testable without mounting anything: the four a
 * proposal passes through, and the ones that only appear when a read fails or a proposal dies.
 */
export type EntryState = 'pending' | 'active' | 'done' | 'abandoned';

export interface StageEntry {
  label: string;
  detail: string;
  state: EntryState;
}

/**
 * The three stages, with the one currently in play marked active.
 *
 * A rejected or cancelled proposal marks the stage it died at rather than
 * carrying on: nothing further happens to it, and showing "waiting for approval"
 * against a cancelled proposal would have someone waiting for good.
 */
export function stageStates(proposal: SquadsProposalRef, stage: SquadsProposalStage | null): StageEntry[] {
  const threshold = stage?.threshold ?? proposal.threshold;
  const approvals = stage?.approvals ?? 0;
  const abandoned = stage?.status === 'REJECTED' || stage?.status === 'CANCELLED';
  const executed = stage?.status === 'EXECUTED';
  const executing = stage?.status === 'EXECUTING';
  // The account says APPROVED outright; the counted fallback is for a proposal whose
  // account could not be read, where the threshold is all there is to compare against.
  const approved = executed || executing || stage?.status === 'APPROVED' || (threshold > 0 && approvals >= threshold);

  return [
    {
      label: 'Proposed',
      // The account existing is what "proposed" means; there is no earlier record of it.
      detail: stage?.onChain ? 'The proposal is on chain.' : 'Submitted; waiting for the transaction to land.',
      state: stage?.onChain ? 'done' : 'active',
    },
    {
      label: 'Approved',
      detail: abandoned
        ? `${stage?.status === 'REJECTED' ? 'Rejected' : 'Cancelled'} by the multisig.`
        : `${approvals} of ${threshold} approval${threshold === 1 ? '' : 's'} in the Squads app.`,
      state: abandoned ? 'abandoned' : approved ? 'done' : stage ? 'active' : 'pending',
    },
    {
      label: 'Executed',
      detail: executed ? 'Executed.' : executing ? 'Executing now.' : abandoned ? 'Will not execute.' : 'Runs once a member executes the approved proposal.',
      state: executed ? 'done' : abandoned ? 'abandoned' : approved ? 'active' : 'pending',
    },
  ];
}

export function statusChipLabel(stage: SquadsProposalStage | null, waiting: boolean): string {
  if (!stage) return waiting ? 'Indexing' : 'Unknown';
  switch (stage.status) {
    case 'EXECUTED':
      return 'Executed';
    case 'EXECUTING':
      return 'Executing';
    case 'APPROVED':
      return 'Ready to execute';
    case 'REJECTED':
      return 'Rejected';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return `${stage.approvals} of ${stage.threshold ?? '?'} approvals`;
  }
}

export function statusChipClass(status: SquadsProposalStage['status'] | undefined): string {
  if (status === 'EXECUTED') return 'bg-emerald-600 text-white';
  if (status === 'REJECTED' || status === 'CANCELLED') return 'bg-red-600 text-white';
  if (status === 'APPROVED' || status === 'EXECUTING') return 'bg-blue-600 text-white';
  return 'bg-[#111111] text-white';
}
