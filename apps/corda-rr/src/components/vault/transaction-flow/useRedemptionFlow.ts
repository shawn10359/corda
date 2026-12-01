import { useEffect, useRef, useState } from 'react';
import { submitRedemption } from '@/lib/mock-data';
import { track } from '@/lib/analytics';
import { REDEMPTION_WORDING_VERSION } from '@/lib/legal-documents';
import { isUserRejectedError } from '@/lib/transaction-error';

export interface RedemptionResult {
  txHash: string;
  usdc: number;
  requestedAt: string;
}

type RedemptionModalStep = { type: 'review' } | { type: 'submitting' } | { type: 'submitted'; result: RedemptionResult } | { type: 'failed'; error: Error };

export type RedemptionMethod = 'instant' | 'standard';

/** The Redeem form's values that a redemption request is made from. */
export interface RedemptionRequest {
  amount: number;
  method: RedemptionMethod;
  usdcEstimate: number;
  fees: number;
  walletAddress: string;
}

interface UseRedemptionFlowOptions {
  /** Whether the modal is showing. */
  open?: boolean;
  /** The Redeem form's current values. */
  request: RedemptionRequest;
  onOpenChange: (open: boolean) => void;
  onComplete: () => void;
}

export function useRedemptionFlow({ open = true, request: formRequest, onOpenChange, onComplete }: UseRedemptionFlowOptions) {
  const [step, setStep] = useState<RedemptionModalStep>({ type: 'review' });
  // The form's values at the moment the investor confirmed. Closing the
  // modal mid-request leaves the Redeem form editable, so everything after
  // Confirm (the request itself, a retry, and the in-progress, submitted and
  // failed screens) uses these rather than whatever the form holds now.
  const [submittedRequest, setSubmittedRequest] = useState<RedemptionRequest | null>(null);
  const [tosAccepted, setTosAccepted] = useState(false);
  const [redemptionTermsAccepted, setRedemptionTermsAccepted] = useState(false);
  // Double-click guard. A `useState` flag isn't safe — the closure captures
  // a stale `step` across renders. CONVENTIONS rule #2.
  const inFlightRef = useRef(false);
  // CONVENTIONS rule #3: stable UUID per logical operation, reused on retry,
  // cleared in `reset()` when the flow ends.
  const idempotencyKeyRef = useRef<string | null>(null);
  // Set when the investor closes the modal while the wallet request is still
  // open. The app cannot withdraw a wallet's approval prompt, so the request
  // stays live: the flow keeps waiting for the answer and reopens the modal
  // to show it, rather than losing track of a redemption that still goes
  // through.
  const closedWhileSigningRef = useRef(false);
  // Reopened by the investor: the wallet's answer now shows in place as usual.
  useEffect(() => {
    if (open) closedWhileSigningRef.current = false;
  }, [open]);

  const ensureIdempotencyKey = () => {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }
    return idempotencyKeyRef.current;
  };

  const reset = () => {
    setStep({ type: 'review' });
    setTosAccepted(false);
    setRedemptionTermsAccepted(false);
    inFlightRef.current = false;
    idempotencyKeyRef.current = null;
    closedWhileSigningRef.current = false;
    setSubmittedRequest(null);
  };

  const handleRedemption = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    // A retry resends the request that was confirmed, under the same
    // idempotency key, even if the form has changed since.
    const request = submittedRequest ?? formRequest;
    const { amount, method } = request;
    setSubmittedRequest(request);
    setStep({ type: 'submitting' });
    try {
      const result = await submitRedemption(amount, method, {
        idempotencyKey: ensureIdempotencyKey(),
        ...(redemptionTermsAccepted ? { redemptionWordingVersion: REDEMPTION_WORDING_VERSION } : {}),
      });
      setStep({ type: 'submitted', result });
      track('redemption_submitted', { method, amount_usdc: result.usdc });
      if (closedWhileSigningRef.current) {
        closedWhileSigningRef.current = false;
        onOpenChange(true);
      }
    } catch (err) {
      track('redemption_failed', { method });
      if (closedWhileSigningRef.current) {
        closedWhileSigningRef.current = false;
        // Rejecting in the wallet after closing the modal is the cancel the
        // investor meant: nothing to show.
        if (isUserRejectedError(err)) {
          reset();
          return;
        }
        onOpenChange(true);
      }
      setStep({
        type: 'failed',
        error: err instanceof Error ? err : new Error('Redemption request could not be processed'),
      });
      inFlightRef.current = false;
    }
  };

  const handleClose = () => {
    if (step.type === 'submitting') {
      // Hide the modal but keep the flow, so the wallet's answer is still
      // tracked and reopening it (e.g. clicking Redeem again) shows this
      // request instead of starting a second one. The Redeem form is usable
      // again meanwhile; `submittedRequest` keeps what was actually signed.
      closedWhileSigningRef.current = true;
      onOpenChange(false);
      return;
    }
    onOpenChange(false);
    if (step.type === 'submitted') {
      onComplete();
    }
    setTimeout(reset, 300);
  };

  return {
    step,
    /** What the screens show: the confirmed request once there is one, else the form's current values. */
    request: submittedRequest ?? formRequest,
    tosAccepted,
    setTosAccepted,
    redemptionTermsAccepted,
    setRedemptionTermsAccepted,
    handleRedemption,
    handleClose,
  };
}
