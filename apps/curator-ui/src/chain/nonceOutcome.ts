/**
 * What became of a submitted transaction the UI stopped waiting on.
 *
 * A durable-nonce transaction has no blockhash window — it stays landable until the
 * `expires_at` it was signed with — so a timeout says nothing. Two readings settle it
 * instead: the signature's status, definitive whenever found, and the nonce account,
 * which is single-use, so a value that has moved on means something landed.
 *
 * | signature          | nonce                             | verdict                     |
 * |--------------------|-----------------------------------|-----------------------------|
 * | succeeded / failed | —                                 | confirmed / failed on chain |
 * | not found          | advanced                          | dead — safe to rebuild      |
 * | not found          | unchanged or n/a, before deadline | pending, keep waiting       |
 * | not found          | unchanged or n/a, past deadline   | dead — expired              |
 * | not found          | unreadable                        | unknown, keep asking        |
 */

/** What the signature lookup found. `notFound` covers "not yet" and "never". */
export type SignatureObservation = 'succeeded' | 'failed' | 'notFound';

/**
 * The nonce the transaction was built against, compared with the account now.
 * `unreadable` is an RPC that did not answer — absence of evidence, not evidence.
 */
export type NonceObservation = 'unchanged' | 'advanced' | 'unreadable' | 'notApplicable';

export interface OutcomeObservation {
  signature: SignatureObservation;
  nonce: NonceObservation;
  /** Unix seconds. Compared against the deadline the transaction was signed with. */
  now: number;
  /** Unix seconds on the chain's clock, or null when the caller was not told one. */
  expiresAt: number | null;
}

export type Outcome =
  /** It landed and succeeded. */
  | { kind: 'confirmed' }
  /** It landed and the program rejected it. */
  | { kind: 'failed'; reason: 'onChainError' }
  /** It can never land. Safe to rebuild: nothing of this attempt can still arrive. */
  | { kind: 'dead'; reason: 'nonceConsumed' | 'expired' }
  /** Still landable. Keep waiting; a rebuild now would race it. */
  | { kind: 'pending' }
  /** Nothing conclusive was read. Keep asking. */
  | { kind: 'unknown' };

/**
 * Decide one round of observations, per the table above.
 *
 * Anything short of proof returns `pending` or `unknown`, never `dead` — an operator
 * told an operation failed will rebuild it, and doing that while the first attempt can
 * still land is how the record ends up disagreeing with the chain.
 */
export function resolveOutcome(observation: OutcomeObservation): Outcome {
  const { signature, nonce, now, expiresAt } = observation;

  if (signature === 'succeeded') return { kind: 'confirmed' };
  if (signature === 'failed') return { kind: 'failed', reason: 'onChainError' };

  // The signature is not on chain. Something else has to say whether it still could be.
  if (nonce === 'advanced') return { kind: 'dead', reason: 'nonceConsumed' };

  // Only trust the deadline when the nonce was readable: an unreadable one past the
  // deadline could still be a landed transaction whose status we failed to read.
  if (nonce === 'unchanged' || nonce === 'notApplicable') {
    if (expiresAt !== null && now >= expiresAt) return { kind: 'dead', reason: 'expired' };
    return { kind: 'pending' };
  }

  return { kind: 'unknown' };
}

/** Whether a rebuild is safe: only once nothing of the first attempt can arrive. */
export function canRebuild(outcome: Outcome): boolean {
  return outcome.kind === 'dead' || (outcome.kind === 'failed' && outcome.reason === 'onChainError');
}

/** Whether to keep asking, or whether this round was the last one. */
export function shouldKeepPolling(outcome: Outcome): boolean {
  return outcome.kind === 'pending' || outcome.kind === 'unknown';
}

/** What the operator is told, in the terms the ticket cares about. */
export function outcomeMessage(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'confirmed':
      return 'Confirmed on Solana.';
    case 'failed':
      return 'The transaction landed and was rejected on chain.';
    case 'dead':
      return outcome.reason === 'nonceConsumed'
        ? // The nonce moved on without us, so this attempt is spent rather than slow.
          'This transaction can no longer land — its signing nonce was used by another transaction. Nothing was applied; it is safe to prepare it again.'
        : 'This transaction can no longer land — it passed the deadline it was signed with. Nothing was applied; it is safe to prepare it again.';
    case 'pending':
      return 'Not confirmed yet. It has no blockhash expiry, so it can still land — this will keep checking.';
    default:
      return 'Still checking whether this transaction landed.';
  }
}
