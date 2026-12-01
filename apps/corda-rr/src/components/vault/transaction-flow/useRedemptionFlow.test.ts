/**
 * Smoke test for the redemption hook's double-submit guard.
 *
 * The guard (`inFlightRef`) lives inside `handleRedemption`.
 * This test exists so a future refactor does not silently regress the guard.
 *
 * Required by CONVENTIONS.md fintech rule #2 (form double-submit lock) and
 * referenced by rule #8 (test coverage minimum).
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('@/lib/mock-data', () => ({
  submitRedemption: vi.fn(),
}));

import { submitRedemption } from '@/lib/mock-data';
import { useRedemptionFlow, type RedemptionRequest } from '@/components/vault/transaction-flow/useRedemptionFlow';
import { REDEMPTION_WORDING_VERSION } from '@/lib/legal-documents';

const mockedSubmit = submitRedemption as unknown as ReturnType<typeof vi.fn>;

const SIGNED_REQUEST: RedemptionRequest = {
  amount: 1000,
  method: 'instant',
  usdcEstimate: 1029.47,
  fees: 5.17,
  walletAddress: 'J4AJwallet',
};

function makeOptions() {
  return {
    request: SIGNED_REQUEST,
    onOpenChange: vi.fn(),
    onComplete: vi.fn(),
  };
}

describe('useRedemptionFlow — double-submit guard', () => {
  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls handleRedemption only once when handleRedemption fires twice in the same tick', () => {
    // Hold the redemption promise pending so the hook stays in the
    // "submitting → submitRedemption awaiting" state across both calls.
    mockedSubmit.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    act(() => {
      result.current.handleRedemption();
      result.current.handleRedemption();
    });

    expect(mockedSubmit).toHaveBeenCalledTimes(1);
  });

  it('allows a retry after a failed submission', async () => {
    // First submission rejects.
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    await act(async () => {
      result.current.handleRedemption();
    });

    expect(result.current.step.type).toBe('failed');

    // Second submission is pending — the guard must NOT block this retry.
    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));

    act(() => {
      result.current.handleRedemption();
    });

    expect(mockedSubmit).toHaveBeenCalledTimes(2);
    expect(result.current.step.type).toBe('submitting');
  });

  it('reuses the same idempotency key across confirm → retry-after-failure', async () => {
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));

    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    await act(async () => {
      result.current.handleRedemption();
    });

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));

    act(() => {
      result.current.handleRedemption();
    });

    const firstKey = mockedSubmit.mock.calls[0][2]?.idempotencyKey;
    const secondKey = mockedSubmit.mock.calls[1][2]?.idempotencyKey;

    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
  });
});

// PROT-4195: the app cannot withdraw a wallet's approval prompt, so closing
// the modal while it is open must not lose track of the request.
describe('useRedemptionFlow — closing while the wallet request is open', () => {
  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A submitRedemption call the test settles by hand. */
  function deferredSubmit() {
    let resolve!: (v: { txHash: string; usdc: number; requestedAt: string }) => void;
    let reject!: (e: Error) => void;
    mockedSubmit.mockReturnValueOnce(
      new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      })
    );
    return { resolve, reject };
  }

  function closeWhileSigning(options: ReturnType<typeof makeOptions>) {
    vi.useFakeTimers();
    const wallet = deferredSubmit();
    const hook = renderHook(() => useRedemptionFlow(options));
    act(() => {
      hook.result.current.handleRedemption();
    });
    act(() => {
      hook.result.current.handleClose();
      vi.advanceTimersByTime(300);
    });
    return { ...hook, wallet };
  }

  it('hides the modal but keeps the request, so Redeem cannot start a second one', () => {
    const options = makeOptions();
    const { result } = closeWhileSigning(options);

    expect(options.onOpenChange).toHaveBeenLastCalledWith(false);
    expect(result.current.step.type).toBe('submitting');

    act(() => {
      result.current.handleRedemption();
    });
    expect(mockedSubmit).toHaveBeenCalledTimes(1);
  });

  it('reopens on the confirmation when the investor then approves in the wallet', async () => {
    const options = makeOptions();
    const { result, wallet } = closeWhileSigning(options);

    await act(async () => {
      wallet.resolve({ txHash: 'sig', usdc: 1029.47, requestedAt: 'now' });
    });

    expect(options.onOpenChange).toHaveBeenLastCalledWith(true);
    expect(result.current.step.type).toBe('submitted');
  });

  it('stays closed and resets when the investor then rejects in the wallet', async () => {
    const options = makeOptions();
    const { result, wallet } = closeWhileSigning(options);

    await act(async () => {
      wallet.reject(new Error('User rejected the request.'));
    });

    expect(options.onOpenChange).not.toHaveBeenCalledWith(true);
    expect(result.current.step.type).toBe('review');
  });

  it('reopens on the failure when the request fails for another reason', async () => {
    const options = makeOptions();
    const { result, wallet } = closeWhileSigning(options);

    await act(async () => {
      wallet.reject(new Error('Transaction simulation failed'));
    });

    expect(options.onOpenChange).toHaveBeenLastCalledWith(true);
    expect(result.current.step.type).toBe('failed');
  });

  it('shows a wallet rejection in place once the investor has reopened the modal', async () => {
    vi.useFakeTimers();
    const options = makeOptions();
    const wallet = deferredSubmit();
    const { result, rerender } = renderHook(({ open }: { open: boolean }) => useRedemptionFlow({ ...options, open }), {
      initialProps: { open: true },
    });
    act(() => {
      result.current.handleRedemption();
    });
    act(() => {
      result.current.handleClose();
      vi.advanceTimersByTime(300);
    });
    rerender({ open: false });
    // Reopened from the Redeem form while the wallet prompt is still up.
    rerender({ open: true });

    await act(async () => {
      wallet.reject(new Error('User rejected the request.'));
    });

    expect(result.current.step.type).toBe('failed');
  });
});

// Closing mid-request leaves the Redeem form editable, so what was signed
// must not follow later edits to the form.
describe('useRedemptionFlow — keeps the signed request when the form changes', () => {
  const EDITED_REQUEST: RedemptionRequest = {
    amount: 250,
    method: 'standard',
    usdcEstimate: 257.37,
    fees: 1.29,
    walletAddress: 'J4AJwallet',
  };

  beforeEach(() => {
    mockedSubmit.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderWithForm(options: ReturnType<typeof makeOptions>) {
    return renderHook(({ request }: { request: RedemptionRequest }) => useRedemptionFlow({ ...options, request }), {
      initialProps: { request: SIGNED_REQUEST },
    });
  }

  it('shows the form values before Confirm', () => {
    const { result, rerender } = renderWithForm(makeOptions());
    rerender({ request: EDITED_REQUEST });
    expect(result.current.request).toEqual(EDITED_REQUEST);
  });

  it('shows the signed values on the confirmation after the form was edited behind a closed modal', async () => {
    vi.useFakeTimers();
    let approve!: (v: { txHash: string; usdc: number; requestedAt: string }) => void;
    mockedSubmit.mockReturnValueOnce(new Promise((res) => (approve = res)));
    const options = makeOptions();
    const { result, rerender } = renderWithForm(options);

    act(() => {
      result.current.handleRedemption();
    });
    act(() => {
      result.current.handleClose();
      vi.advanceTimersByTime(300);
    });
    rerender({ request: EDITED_REQUEST });
    expect(result.current.request).toEqual(SIGNED_REQUEST);

    await act(async () => {
      approve({ txHash: 'sig', usdc: 1029.47, requestedAt: 'now' });
    });

    expect(result.current.step.type).toBe('submitted');
    expect(result.current.request).toEqual(SIGNED_REQUEST);
  });

  it('retries the signed request, not the edited form', async () => {
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));
    const { result, rerender } = renderWithForm(makeOptions());

    await act(async () => {
      result.current.handleRedemption();
    });
    rerender({ request: EDITED_REQUEST });

    mockedSubmit.mockReturnValueOnce(new Promise(() => {}));
    act(() => {
      result.current.handleRedemption();
    });

    expect(mockedSubmit.mock.calls[1].slice(0, 2)).toEqual([1000, 'instant']);
    expect(result.current.request).toEqual(SIGNED_REQUEST);
  });

  it('goes back to the form values once the flow closes', async () => {
    vi.useFakeTimers();
    mockedSubmit.mockRejectedValueOnce(new Error('network error'));
    const { result, rerender } = renderWithForm(makeOptions());

    await act(async () => {
      result.current.handleRedemption();
    });
    rerender({ request: EDITED_REQUEST });
    act(() => {
      result.current.handleClose();
      vi.advanceTimersByTime(300);
    });

    expect(result.current.request).toEqual(EDITED_REQUEST);
  });
});

describe('useRedemptionFlow — payment-in-full acceptance', () => {
  beforeEach(() => {
    mockedSubmit.mockReset();
    mockedSubmit.mockReturnValue(new Promise(() => {}));
  });

  it('sends the wording version only once the acceptance is ticked', () => {
    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    act(() => {
      result.current.handleRedemption();
    });
    expect(mockedSubmit.mock.calls[0][2]).not.toHaveProperty('redemptionWordingVersion');
  });

  it('sends the current wording version when accepted', () => {
    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    act(() => {
      result.current.setRedemptionTermsAccepted(true);
    });
    act(() => {
      result.current.handleRedemption();
    });
    expect(mockedSubmit.mock.calls[0][2]).toMatchObject({
      redemptionWordingVersion: REDEMPTION_WORDING_VERSION,
    });
  });

  it('clears the acceptance when the flow closes', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useRedemptionFlow(makeOptions()));

    act(() => {
      result.current.setRedemptionTermsAccepted(true);
    });
    act(() => {
      result.current.handleClose();
      vi.advanceTimersByTime(300);
    });
    expect(result.current.redemptionTermsAccepted).toBe(false);
  });
});
