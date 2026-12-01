/**
 * A Squads proposal as the curator UI holds it, and how the indexer's payload becomes one.
 *
 * Its own module so the shapes a page renders can be exercised without the chain layer around
 * them: nothing here reaches for a wallet, an RPC or the DOM.
 */
/**
 * The handle for a proposal: the multisig and its own transaction counter. Every
 * account involved derives from those two, which is why they are what gets kept.
 */
export interface SquadsProposalRef {
  multisig: string;
  vaultIndex: number;
  /** A `u64`, as a string — it can exceed what a JS number holds exactly. */
  transactionIndex: string;
  proposal: string;
  /** Approvals this proposal needed when it was created. */
  threshold: number;
}

/**
 * How far a proposal has got, as the indexer has seen it.
 *
 * `approvals` is counted from the approve instructions that landed, so it can lag
 * the chain by an indexing cycle. It never runs ahead of it.
 */
export interface SquadsProposalStage {
  multisig: string;
  transactionIndex: string;
  proposalAccount: string;
  /**
   * `APPROVED` and `EXECUTING` come only from the proposal account — no instruction announces
   * either — so they appear when the chain read succeeded and never otherwise.
   */
  status: 'DRAFT' | 'ACTIVE' | 'APPROVED' | 'EXECUTING' | 'EXECUTED' | 'REJECTED' | 'CANCELLED';
  /**
   * Whether a proposal account was there to read. False means there is nothing on chain yet —
   * the transaction has not landed — or nothing left, because the account was closed after
   * execution. Either way the status below is a default, not an observation.
   */
  onChain: boolean;
  approvals: number;
  threshold: number | null;
}

/** What the curator backend returns after reading the accounts. */
export interface BackendSquadsProposal {
  multisig: string;
  transactionIndex: string;
  proposal: string;
  threshold?: number;
  state?: {
    status: string;
    approvals: number;
    rejections: number;
  };
}

const PROPOSAL_STATUSES: ReadonlyArray<SquadsProposalStage['status']> = ['DRAFT', 'ACTIVE', 'APPROVED', 'EXECUTING', 'EXECUTED', 'REJECTED', 'CANCELLED'];

function normalizeProposalStatus(value: string | undefined): SquadsProposalStage['status'] {
  // An unrecognised status reads as still open rather than as a terminal state: a
  // proposal shown as finished when it is not is the mistake that loses an operation.
  return PROPOSAL_STATUSES.find((status) => status === value) ?? 'ACTIVE';
}

export function toProposalStage(payload: BackendSquadsProposal): SquadsProposalStage {
  return {
    multisig: payload.multisig,
    transactionIndex: String(payload.transactionIndex),
    proposalAccount: payload.proposal,
    status: normalizeProposalStatus(payload.state?.status),
    // No proposal account: either the transaction has not landed yet, or it was closed
    // after execution. Neither is a state, so the caller is told there is nothing to read.
    onChain: payload.state !== undefined,
    approvals: payload.state?.approvals ?? 0,
    threshold: payload.threshold ?? null,
  };
}
