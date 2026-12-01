import { describe, expect, it } from 'vitest';

import {
  canRebuild,
  outcomeMessage,
  resolveOutcome,
  shouldKeepPolling,
  type NonceObservation,
  type OutcomeObservation,
  type SignatureObservation,
} from '../src/chain/nonceOutcome';

/**
 * What the UI concludes about a transaction it stopped waiting on.
 *
 * The failure this guards against is a confident wrong answer. A durable-nonce
 * transaction has no blockhash expiry, so a timeout says nothing at all — and an
 * operator told it failed will rebuild, leaving the record disagreeing with the chain.
 * Every case below is about refusing to say "failed" without proof.
 */

const NOW = 1_700_000_000;

function observed(signature: SignatureObservation, nonce: NonceObservation, overrides: Partial<OutcomeObservation> = {}): OutcomeObservation {
  return { signature, nonce, now: NOW, expiresAt: NOW + 3600, ...overrides };
}

describe('a signature that was found settles it outright', () => {
  it('confirms when the transaction landed and succeeded', () => {
    // Whatever the nonce says: the transaction is on chain and it worked.
    for (const nonce of ['unchanged', 'advanced', 'unreadable'] as const) {
      expect(resolveOutcome(observed('succeeded', nonce))).toEqual({ kind: 'confirmed' });
    }
  });

  it('fails when the transaction landed and the program rejected it', () => {
    const outcome = resolveOutcome(observed('failed', 'advanced'));

    expect(outcome).toEqual({ kind: 'failed', reason: 'onChainError' });
    expect(canRebuild(outcome)).toBe(true);
  });
});

describe('a signature that is absent needs a second opinion', () => {
  it('is dead once the nonce has moved on', () => {
    // A nonce is single-use. It advanced, and not for us — nothing built against the
    // old value can ever land, so this is a fact rather than a timeout.
    const outcome = resolveOutcome(observed('notFound', 'advanced'));

    expect(outcome).toEqual({ kind: 'dead', reason: 'nonceConsumed' });
    expect(canRebuild(outcome)).toBe(true);
    expect(shouldKeepPolling(outcome)).toBe(false);
  });

  it('is still pending while the nonce is untouched and the deadline is ahead', () => {
    // The case the old thirty-second timeout got wrong.
    const outcome = resolveOutcome(observed('notFound', 'unchanged'));

    expect(outcome).toEqual({ kind: 'pending' });
    expect(canRebuild(outcome)).toBe(false);
    expect(shouldKeepPolling(outcome)).toBe(true);
  });

  it('is dead once the signed deadline has passed', () => {
    // `expires_at` is checked by the rbac program, so past it nothing can land even
    // though the nonce is still sitting there unused.
    const outcome = resolveOutcome(observed('notFound', 'unchanged', { expiresAt: NOW - 1 }));

    expect(outcome).toEqual({ kind: 'dead', reason: 'expired' });
    expect(canRebuild(outcome)).toBe(true);
  });

  it('keeps waiting when it was never told a deadline', () => {
    // No deadline reported: the nonce is then the only thing that can end the wait,
    // and guessing a timeout here is what this replaces.
    const outcome = resolveOutcome(observed('notFound', 'unchanged', { expiresAt: null }));

    expect(outcome).toEqual({ kind: 'pending' });
  });
});

describe('an unreadable chain is not an answer', () => {
  it('says unknown rather than failed when the nonce could not be read', () => {
    const outcome = resolveOutcome(observed('notFound', 'unreadable'));

    expect(outcome).toEqual({ kind: 'unknown' });
    expect(canRebuild(outcome)).toBe(false);
    expect(shouldKeepPolling(outcome)).toBe(true);
  });

  it('does not call it dead on a passed deadline it cannot corroborate', () => {
    // The deadline has gone by, but the node is not answering — the transaction may
    // have landed before it and simply not been read back yet.
    const outcome = resolveOutcome(observed('notFound', 'unreadable', { expiresAt: NOW - 1 }));

    expect(outcome).toEqual({ kind: 'unknown' });
    expect(canRebuild(outcome)).toBe(false);
  });
});

describe('a transaction with no nonce behind it', () => {
  it('waits on its deadline like any other', () => {
    expect(resolveOutcome(observed('notFound', 'notApplicable'))).toEqual({ kind: 'pending' });
    expect(resolveOutcome(observed('notFound', 'notApplicable', { expiresAt: NOW - 1 }))).toEqual({ kind: 'dead', reason: 'expired' });
  });
});

describe('what the operator is told', () => {
  it('never reports an unresolved transaction as failed', () => {
    for (const outcome of [resolveOutcome(observed('notFound', 'unchanged')), resolveOutcome(observed('notFound', 'unreadable'))]) {
      expect(outcomeMessage(outcome)).not.toMatch(/failed/i);
      expect(canRebuild(outcome)).toBe(false);
    }
  });

  it('says a dead transaction applied nothing, so a rebuild is safe', () => {
    const message = outcomeMessage(resolveOutcome(observed('notFound', 'advanced')));

    expect(message).toMatch(/no longer land/i);
    expect(message).toMatch(/nothing was applied/i);
  });
});
