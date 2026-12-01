/**
 * Transactions submitted but not yet resolved, kept where a page reload cannot lose
 * them.
 *
 * The outcome of a durable-nonce transaction can arrive minutes after the UI gives up
 * waiting, and the operator's instinct on an unresolved screen is to reload it. Held
 * in component state, everything needed to ask the question again — the signature, the
 * nonce it was built against, the deadline — goes with the page, and the operator is
 * left with no way to find out what happened. So it is written down instead.
 *
 * `localStorage` rather than a server: this is one operator's view of one attempt, it
 * is worthless to anyone else, and the answer it leads to is on chain either way. Every
 * access is guarded — a private window or blocked site data throws on access rather
 * than returning empty — and a failure degrades to "not remembered", which is the
 * behaviour this replaces.
 */

export interface PendingTransaction {
  /** What was submitted. The handle every later question is asked with. */
  signature: string;
  /** The nonce account, or null for a transaction bounded by its blockhash. */
  nonceAccount: string | null;
  /** The nonce value it was built against, so a moved-on account is detectable. */
  nonceValue: string | null;
  /** Unix seconds on the chain's clock; null when the backend reported none. */
  expiresAt: number | null;
  /** For the operator: which operation this was. */
  instruction: string;
  /** ISO 8601, for showing how long it has been outstanding. */
  submittedAt: string;
}

const STORAGE_PREFIX = 'curator.pendingTransaction.';

/**
 * Remember an attempt whose outcome is not yet known.
 *
 * Keyed by the operation, not the signature: the page that comes looking knows which
 * operation it is showing and nothing else. Only one attempt per operation can be
 * outstanding — a nonce is single-use — so one slot is the right shape.
 */
export function rememberPendingTransaction(key: string, pending: PendingTransaction): void {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(pending));
  } catch {
    // Not remembering is survivable: the operator sees an unresolved transaction for
    // this page's lifetime, which is exactly what happened before any of this existed.
  }
}

/** The attempt outstanding for this operation, if one was remembered and still parses. */
export function readPendingTransaction(key: string): PendingTransaction | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingTransaction>;
    // Written by an older build, or edited by hand: without a signature there is no
    // question to ask, so treat it as nothing rather than half-trusting it.
    if (typeof parsed.signature !== 'string' || !parsed.signature) return null;
    return {
      signature: parsed.signature,
      nonceAccount: parsed.nonceAccount ?? null,
      nonceValue: parsed.nonceValue ?? null,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : null,
      instruction: parsed.instruction ?? '',
      submittedAt: parsed.submittedAt ?? '',
    };
  } catch {
    return null;
  }
}

/** Drop it once its outcome is known — settled attempts are not pending. */
export function forgetPendingTransaction(key: string): void {
  try {
    window.localStorage.removeItem(STORAGE_PREFIX + key);
  } catch {
    // Nothing to do: a record that cannot be removed is re-resolved on the next visit
    // and reaches the same verdict, since the chain has not changed.
  }
}
