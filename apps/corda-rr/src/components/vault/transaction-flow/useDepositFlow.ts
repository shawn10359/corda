import { useEffect, useRef, useState } from 'react';
import { submitDeposit } from '@/lib/mock-data';
import { track } from '@/lib/analytics';
import type { DepositLegalDocumentKey, LegalDocumentKey } from '@/lib/legal-documents';
import { typedNameInBounds, type Signatory } from '@/lib/signatory';

export interface DepositResult {
  txHash: string;
  vtokens: number;
}

export type DepositModalStep =
  | { type: 'review' }
  | { type: 'submitting' }
  | { type: 'confirming'; result: DepositResult }
  | { type: 'confirmed'; result: DepositResult }
  | { type: 'failed'; error: Error };

const REQUIRED_CONFIRMATIONS = 12;
// Total mock confirming window matches the existing 8s scheduleConfirmation
// timer — divided across REQUIRED_CONFIRMATIONS ticks.
const CONFIRMATION_TICK_MS = Math.round(8000 / REQUIRED_CONFIRMATIONS);

interface UseDepositFlowOptions {
  amount: number;
  onOpenChange: (open: boolean) => void;
  onComplete: () => void;
  onMinimize?: (step: DepositModalStep) => void;
  resumeStep?: DepositModalStep;
  open: boolean;
  /** Documents the investor must acknowledge before Confirm is enabled.
   *  Empty (the default) leaves the flow ungated. */
  requiredDocuments?: readonly DepositLegalDocumentKey[];
  /** Who signs the Subscription Agreement. Omitted leaves the flow ungated;
   *  `null` is still loading. */
  signatory?: Signatory | null;
}

const prefillOf = (s: Signatory | null | undefined) => (s?.subject === 'individual' ? (s.name ?? '') : (s?.signatoryName ?? ''));
const investorPrefillOf = (s: Signatory | null | undefined) => (s?.subject === 'company' ? (s.name ?? '') : '');

export function useDepositFlow({ amount, onOpenChange, onComplete, onMinimize, resumeStep, open, requiredDocuments = [], signatory }: UseDepositFlowOptions) {
  const [step, setStep] = useState<DepositModalStep>(resumeStep ?? { type: 'review' });
  const [acceptedDocuments, setAcceptedDocuments] = useState<readonly LegalDocumentKey[]>([]);
  const [typedName, setTypedName] = useState('');
  const [investorName, setInvestorName] = useState('');
  const [signatoryTitle, setSignatoryTitle] = useState('');
  const [authorityConfirmed, setAuthorityConfirmed] = useState(false);
  const touchedRef = useRef(false);
  const [notifications, setNotifications] = useState(true);
  const [confirmations, setConfirmations] = useState(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Double-click guard. A `useState` flag isn't safe — the closure captures
  // a stale `step` across renders. CONVENTIONS rule #2.
  const inFlightRef = useRef(false);
  // CONVENTIONS rule #3: stable UUID per logical operation, reused on retry,
  // cleared in `reset()` when the flow ends.
  const idempotencyKeyRef = useRef<string | null>(null);

  const isDocumentAccepted = (document: LegalDocumentKey) => acceptedDocuments.includes(document);

  const setDocumentAccepted = (document: LegalDocumentKey, accepted: boolean) => {
    setAcceptedDocuments((current) => {
      if (accepted) {
        return current.includes(document) ? current : [...current, document];
      }
      return current.filter((key) => key !== document);
    });
  };

  const setTypedNameTouched = (value: string) => {
    touchedRef.current = true;
    setTypedName(value);
  };

  const setInvestorNameTouched = (value: string) => {
    touchedRef.current = true;
    setInvestorName(value);
  };

  useEffect(() => {
    if (touchedRef.current) return;
    setTypedName(prefillOf(signatory));
    setInvestorName(investorPrefillOf(signatory));
  }, [signatory]);

  /** Gate for Confirm: every required document acknowledged. */
  const tosAccepted = requiredDocuments.every((document) => acceptedDocuments.includes(document));

  const entity = signatory?.subject === 'company';
  const entityAccepted = !entity || (typedNameInBounds(investorName) && typedNameInBounds(signatoryTitle) && authorityConfirmed);
  const nameAccepted = signatory === undefined ? true : signatory !== null && typedNameInBounds(typedName) && entityAccepted;

  const canConfirm = tosAccepted && nameAccepted;

  const stopTicker = () => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  };

  const reset = () => {
    stopTicker();
    setStep({ type: 'review' });
    setAcceptedDocuments([]);
    touchedRef.current = false;
    setTypedName(prefillOf(signatory));
    setInvestorName(investorPrefillOf(signatory));
    setSignatoryTitle('');
    setAuthorityConfirmed(false);
    setConfirmations(0);
    inFlightRef.current = false;
    idempotencyKeyRef.current = null;
  };

  const ensureIdempotencyKey = () => {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }
    return idempotencyKeyRef.current;
  };

  const documentAcknowledgements = () =>
    requiredDocuments.map((document) => ({
      document,
    }));

  // TODO: Replace with real confirmation polling/subscription against the
  // node — for the mock flow we increment confirmations on a fixed cadence.
  const scheduleConfirmation = (result: DepositResult) => {
    setConfirmations(0);
    stopTicker();
    tickRef.current = setInterval(() => {
      setConfirmations((c) => {
        const next = c + 1;
        if (next >= REQUIRED_CONFIRMATIONS) {
          stopTicker();
          setStep({ type: 'confirmed', result });
          track('deposit_confirmed', { amount_usdc: amount });
          setTimeout(() => {
            onOpenChange(false);
            onComplete();
            setTimeout(reset, 300);
          }, 3000);
        }
        return Math.min(next, REQUIRED_CONFIRMATIONS);
      });
    }, CONFIRMATION_TICK_MS);
  };

  const handleDeposit = async () => {
    if (inFlightRef.current || !canConfirm) return;
    inFlightRef.current = true;
    setStep({ type: 'submitting' });
    try {
      const result = await submitDeposit(amount, {
        idempotencyKey: ensureIdempotencyKey(),
        documentAcknowledgements: documentAcknowledgements(),
        ...(signatory === undefined ? {} : { typedName }),
        ...(entity ? { entity: { investorName, signatoryTitle, authorityConfirmed } } : {}),
      });
      setStep({ type: 'confirming', result });
      track('deposit_submitted', { amount_usdc: amount });
      scheduleConfirmation(result);
    } catch (err) {
      track('deposit_failed', { amount_usdc: amount });
      setStep({ type: 'failed', error: err instanceof Error ? err : new Error('Transaction failed') });
      inFlightRef.current = false;
    }
  };

  const handleClose = () => {
    const isActive = step.type === 'submitting' || step.type === 'confirming' || step.type === 'confirmed' || step.type === 'failed';

    if (isActive && onMinimize) {
      onMinimize(step);
      onOpenChange(false);
      return;
    }

    onOpenChange(false);
    if (step.type === 'confirmed') {
      onComplete();
    }
    setTimeout(reset, 300);
  };

  if (resumeStep && open && step.type === 'review' && resumeStep.type !== 'review') {
    setStep(resumeStep);
  }

  return {
    step,
    tosAccepted,
    acceptedDocuments,
    isDocumentAccepted,
    setDocumentAccepted,
    typedName,
    setTypedName: setTypedNameTouched,
    investorName,
    setInvestorName: setInvestorNameTouched,
    signatoryTitle,
    setSignatoryTitle,
    authorityConfirmed,
    setAuthorityConfirmed,
    signatory,
    nameAccepted,
    canConfirm,
    notifications,
    toggleNotifications: () => setNotifications((n) => !n),
    confirmations,
    requiredConfirmations: REQUIRED_CONFIRMATIONS,
    handleDeposit,
    handleClose,
  };
}
