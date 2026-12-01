import type { CuratorContractSimulation } from '../../app/types';

/**
 * Which review the operator is looking at, as the card knows it.
 *
 * `operation` is matched as well as `instructionName` because the two are not
 * one-to-one: the guided create/add/seal action and the standalone create action
 * share an instruction name.
 */
export interface ReviewIdentity {
  instructionName: string;
  operation: string;
}

/**
 * The result to show in an operation review, or `undefined` for a review that has
 * not been checked yet.
 *
 * `curator.contract.lastSimulation` is persisted, so it outlives the card: closing a
 * review and opening it again leaves the previous attempt's backend status and message
 * in place, and an operator cannot tell whether what they are reading describes the
 * action in front of them or one they abandoned. `checked` is what distinguishes them —
 * a card shows a result only once a check has run during its own lifetime.
 */
export function resultForThisReview(
  last: CuratorContractSimulation | undefined,
  review: ReviewIdentity,
  checked: boolean
): CuratorContractSimulation | undefined {
  if (!checked || !last) return undefined;
  const sameReview = last.instructionName === review.instructionName && last.operation === review.operation;
  return sameReview ? last : undefined;
}
