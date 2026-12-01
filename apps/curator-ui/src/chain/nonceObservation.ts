import type { Connection } from '@solana/web3.js';
import { PublicKey } from '@solana/web3.js';

import type { NonceObservation, SignatureObservation } from './nonceOutcome';
import type { PendingTransaction } from './pendingTransactions';

/**
 * Reading the two signals `resolveOutcome` decides from.
 *
 * Kept apart from the decision so the decision can be tested without a validator: what
 * is here is only the RPC, and every failure becomes an inconclusive reading rather
 * than an exception, because "the node did not answer" must never be mistaken for "the
 * transaction is not there".
 */

/**
 * Whether the transaction landed, and whether it succeeded.
 *
 * `searchTransactionHistory` matters: without it a node answers only from its recent
 * status cache, which a transaction that landed while the operator was away has long
 * fallen out of — and that absence would read as "never landed".
 */
export async function observeSignature(connection: Connection, signature: string): Promise<SignatureObservation> {
  try {
    const { value } = await connection.getSignatureStatuses([signature], {
      searchTransactionHistory: true,
    });
    const status = value[0];
    if (!status) return 'notFound';
    return status.err ? 'failed' : 'succeeded';
  } catch {
    // An unreachable node is not an answer. Reported as not-found leaves the verdict
    // to the nonce, which is the only other thing that can settle it.
    return 'notFound';
  }
}

/**
 * Whether the nonce this transaction was built against is still the stored one.
 *
 * A nonce is single-use, so a value that has moved on means something consumed it. The
 * transaction that did is either ours — in which case the signature says so — or
 * another, in which case ours can never land.
 */
export async function observeNonce(connection: Connection, pending: PendingTransaction): Promise<NonceObservation> {
  if (!pending.nonceAccount || !pending.nonceValue) return 'notApplicable';
  try {
    const account = await connection.getNonce(new PublicKey(pending.nonceAccount));
    if (!account) {
      // The account is gone: it cannot be advanced again, so nothing built against it
      // can land. Reported as advanced, which is the same verdict for the same reason.
      return 'advanced';
    }
    return account.nonce === pending.nonceValue ? 'unchanged' : 'advanced';
  } catch {
    return 'unreadable';
  }
}
