/**
 * Smoke test for the most expensive failure mode in this codebase:
 * a fast double-click on Confirm Deposit firing two real transactions.
 *
 * The fix is `inFlightRef` inside useDepositFlow. This test exists so a
 * future refactor of that hook does not silently regress the guard.
 *
 * Required by CONVENTIONS.md fintech rule #2 (form double-submit lock) and
 * referenced by rule #8 (test coverage minimum).
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('@/lib/mock-data', () => ({
  submitDeposit: vi.fn(),
}));

import { submitDeposit } from '@/lib/mock-data';
import { freeTextSignatory, type Signatory } from '@/lib/signatory';
import { useDepositFlow } from '@/components/vault/transaction-flow/useDepositFlow';

const mockedSubmit = submitDeposit as unknown as ReturnType<typeof vi.fn>;

function makeOptions() {
  return {
    amount: 1000,
    open: true,
    onOpenChange: vi.fn(),
    onComplete: vi.fn(),
  };
}

describe('useDepositFlow — double-submit guard', () => {
  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls submitDeposit only once when handleDeposit fires twice in the same tick', () => {
    // Hold the deposit promise pending so the hook stays in the
    // "submitting → submitDeposit awaiting" state across both calls.
    mockedSubmit.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useDepositFlow(makeOptions()));

    act(() => {
      result.current.handleDeposit();
      result.current.handleDeposit();
    });

    expect(mockedSubmit).toHaveBeenCalledTimes(1);
  });

  it('allows a retry after a failed submission', async () => {
    // First submission rejects.
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useDepositFlow(makeOptions()));

    await act(async () => {
      await result.current.handleDeposit();
    });

    expect(result.current.step.type).toBe('failed');

    // Second submission is pending — the guard must NOT block this retry.
    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));

    act(() => {
      result.current.handleDeposit();
    });

    expect(mockedSubmit).toHaveBeenCalledTimes(2);
    expect(result.current.step.type).toBe('submitting');
  });

  it('reuses the same idempotency key across confirm → retry-after-failure', async () => {
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useDepositFlow(makeOptions()));

    await act(async () => {
      await result.current.handleDeposit();
    });

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));

    act(() => {
      result.current.handleDeposit();
    });

    const firstKey = mockedSubmit.mock.calls[0][1]?.idempotencyKey;
    const secondKey = mockedSubmit.mock.calls[1][1]?.idempotencyKey;

    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
  });
});

/**
 * The review step gates Confirm Deposit on the investor ticking every
 * required offering document. `tosAccepted` drives the disabled state of
 * that button, so it must stay false until all of them are acknowledged.
 */
describe('useDepositFlow — offering-document acceptance', () => {
  const documents = ['offering-memorandum', 'pricing-supplement', 'subscription-agreement', 'tokenized-loan-note'] as const;

  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  function renderGated() {
    return renderHook(() => useDepositFlow({ ...makeOptions(), requiredDocuments: documents }));
  }

  it('is ungated when no documents are required', () => {
    const { result } = renderHook(() => useDepositFlow(makeOptions()));
    expect(result.current.tosAccepted).toBe(true);
  });

  it('stays unaccepted until every required document is ticked', () => {
    const { result } = renderGated();
    expect(result.current.tosAccepted).toBe(false);

    // Every document but the last leaves the deposit gated.
    documents.slice(0, -1).forEach((document) => {
      act(() => result.current.setDocumentAccepted(document, true));
      expect(result.current.isDocumentAccepted(document)).toBe(true);
      expect(result.current.tosAccepted).toBe(false);
    });

    act(() => result.current.setDocumentAccepted(documents[documents.length - 1], true));
    expect(result.current.tosAccepted).toBe(true);
  });

  it('does not submit when the required documents are incomplete', async () => {
    const { result } = renderGated();

    await act(async () => {
      await result.current.handleDeposit();
    });

    expect(mockedSubmit).not.toHaveBeenCalled();
    expect(result.current.step.type).toBe('review');
  });

  it('submits current document versions and reuses them on retry', async () => {
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));
    const { result } = renderGated();

    act(() => {
      documents.forEach((document) => result.current.setDocumentAccepted(document, true));
    });
    await act(async () => {
      await result.current.handleDeposit();
    });

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    act(() => void result.current.handleDeposit());

    const expectedAcknowledgements = [
      { document: 'offering-memorandum' },
      { document: 'pricing-supplement' },
      { document: 'subscription-agreement' },
      { document: 'tokenized-loan-note' },
    ];
    expect(mockedSubmit).toHaveBeenNthCalledWith(1, 1000, {
      idempotencyKey: expect.any(String),
      documentAcknowledgements: expectedAcknowledgements,
    });
    expect(mockedSubmit).toHaveBeenNthCalledWith(2, 1000, {
      idempotencyKey: mockedSubmit.mock.calls[0][1].idempotencyKey,
      documentAcknowledgements: expectedAcknowledgements,
    });
  });

  it('re-gates when a document is unticked', () => {
    const { result } = renderGated();

    act(() => {
      documents.forEach((document) => result.current.setDocumentAccepted(document, true));
    });
    expect(result.current.tosAccepted).toBe(true);

    act(() => result.current.setDocumentAccepted(documents[0], false));
    expect(result.current.tosAccepted).toBe(false);
  });

  it('does not double-record a document ticked twice', () => {
    const { result } = renderGated();

    act(() => {
      result.current.setDocumentAccepted(documents[0], true);
      result.current.setDocumentAccepted(documents[0], true);
    });

    expect(result.current.acceptedDocuments).toEqual([documents[0]]);
  });

  it('clears acceptance once a close from review settles', () => {
    // handleClose defers reset() by 300ms so the close animation can finish.
    vi.useFakeTimers();
    const { result } = renderGated();

    act(() => {
      documents.forEach((document) => result.current.setDocumentAccepted(document, true));
    });
    expect(result.current.tosAccepted).toBe(true);

    act(() => result.current.handleClose());
    act(() => {
      vi.advanceTimersByTime(300);
    });

    // A reopened modal must not inherit the previous deposit's acceptance.
    expect(result.current.acceptedDocuments).toEqual([]);
    expect(result.current.tosAccepted).toBe(false);
  });
});

/**
 * The review step also gates Confirm on the name the investor signs the
 * Subscription Agreement with: any bounded name, pre-filled with the verified
 * one when Sumsub gave us one. The name goes to the backend as typed.
 */
describe('useDepositFlow — subscription signature', () => {
  const documents = ['offering-memorandum', 'pricing-supplement', 'subscription-agreement', 'tokenized-loan-note'] as const;
  const verified: Signatory = {
    subject: 'individual',
    name: 'José Núñez',
    acceptedNames: ['José Núñez', 'Jose Nunez'],
    verified: true,
    signatoryName: null,
  };
  const business: Signatory = {
    ...freeTextSignatory('company'),
    name: 'Acme Ltd',
    signatoryName: 'John Mock-Doe',
  };

  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderWith(signatory: Signatory | null, gated = false) {
    return renderHook(() =>
      useDepositFlow({
        ...makeOptions(),
        signatory,
        ...(gated ? { requiredDocuments: documents } : {}),
      })
    );
  }

  it('is ungated without a signatory', () => {
    const { result } = renderHook(() => useDepositFlow(makeOptions()));
    expect(result.current.nameAccepted).toBe(true);
    expect(result.current.canConfirm).toBe(true);
  });

  it('waits for the signatory', async () => {
    const { result } = renderWith(null);
    expect(result.current.nameAccepted).toBe(false);

    await act(async () => {
      await result.current.handleDeposit();
    });

    expect(mockedSubmit).not.toHaveBeenCalled();
    expect(result.current.step.type).toBe('review');
  });

  it('accepts any bounded name when nothing matches', () => {
    const { result } = renderWith(freeTextSignatory('individual'));
    expect(result.current.nameAccepted).toBe(false);

    for (const typed of ['', '  ', 'a'.repeat(257)]) {
      act(() => result.current.setTypedName(typed));
      expect(result.current.nameAccepted).toBe(false);
    }
    act(() => result.current.setTypedName('Any Name'));
    expect(result.current.nameAccepted).toBe(true);
  });

  it('pre-fills the verified name and accepts any other', () => {
    const { result } = renderWith(verified);
    expect(result.current.typedName).toBe('José Núñez');
    expect(result.current.nameAccepted).toBe(true);

    act(() => result.current.setTypedName('Jose Nunes'));
    expect(result.current.nameAccepted).toBe(true);

    act(() => result.current.setTypedName('   '));
    expect(result.current.nameAccepted).toBe(false);
  });

  it('sends the typed name as typed and reuses it on retry', async () => {
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));
    const { result } = renderWith(freeTextSignatory('individual'), true);

    act(() => {
      documents.forEach((document) => result.current.setDocumentAccepted(document, true));
      result.current.setTypedName('  Jane Public');
    });
    await act(async () => {
      await result.current.handleDeposit();
    });

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    act(() => void result.current.handleDeposit());

    const expected = {
      idempotencyKey: expect.any(String),
      documentAcknowledgements: documents.map((document) => ({ document })),
      typedName: '  Jane Public',
    };
    expect(mockedSubmit).toHaveBeenNthCalledWith(1, 1000, expected);
    expect(mockedSubmit).toHaveBeenNthCalledWith(2, 1000, {
      ...expected,
      idempotencyKey: mockedSubmit.mock.calls[0][1].idempotencyKey,
    });
  });

  it('restores the pre-fill once a close settles', () => {
    vi.useFakeTimers();

    const free = renderWith(freeTextSignatory('individual'));
    act(() => free.result.current.setTypedName('Other'));
    act(() => free.result.current.handleClose());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(free.result.current.typedName).toBe('');

    const matched = renderWith(verified);
    act(() => matched.result.current.setTypedName('Someone Else'));
    act(() => matched.result.current.handleClose());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(matched.result.current.typedName).toBe(verified.name);
    expect(matched.result.current.nameAccepted).toBe(true);
  });

  it("pre-fills a business's names and gates on the whole block", () => {
    const { result } = renderWith(business);
    expect(result.current.investorName).toBe('Acme Ltd');
    expect(result.current.typedName).toBe('John Mock-Doe');
    expect(result.current.nameAccepted).toBe(false);

    act(() => result.current.setSignatoryTitle('Director'));
    expect(result.current.nameAccepted).toBe(false);
    act(() => result.current.setAuthorityConfirmed(true));
    expect(result.current.nameAccepted).toBe(true);

    act(() => result.current.setInvestorName('  '));
    expect(result.current.nameAccepted).toBe(false);
    act(() => result.current.setInvestorName('Acme Holdings'));
    expect(result.current.nameAccepted).toBe(true);
    act(() => result.current.setSignatoryTitle('a'.repeat(257)));
    expect(result.current.nameAccepted).toBe(false);
  });

  it("sends a business's entity block beside the typed name", () => {
    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    const { result } = renderWith(freeTextSignatory('company'), true);
    act(() => {
      documents.forEach((document) => result.current.setDocumentAccepted(document, true));
      result.current.setInvestorName('Acme Ltd');
      result.current.setTypedName('John Mock-Doe');
      result.current.setSignatoryTitle('Director');
      result.current.setAuthorityConfirmed(true);
    });
    act(() => void result.current.handleDeposit());

    expect(mockedSubmit).toHaveBeenCalledWith(1000, {
      idempotencyKey: expect.any(String),
      documentAcknowledgements: documents.map((document) => ({ document })),
      typedName: 'John Mock-Doe',
      entity: {
        investorName: 'Acme Ltd',
        signatoryTitle: 'Director',
        authorityConfirmed: true,
      },
    });
  });

  it("clears a business's block once a close settles", () => {
    vi.useFakeTimers();
    const { result } = renderWith(business);
    act(() => {
      result.current.setInvestorName('Other Co');
      result.current.setSignatoryTitle('CEO');
      result.current.setAuthorityConfirmed(true);
    });
    act(() => result.current.handleClose());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.investorName).toBe('Acme Ltd');
    expect(result.current.typedName).toBe('John Mock-Doe');
    expect(result.current.signatoryTitle).toBe('');
    expect(result.current.authorityConfirmed).toBe(false);
  });
});
