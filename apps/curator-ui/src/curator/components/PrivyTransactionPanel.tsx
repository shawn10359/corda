import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useFetcher } from 'react-router';
import { usePrivy } from '@privy-io/react-auth';
import { useCreateWallet, useSignTransaction, useWallets } from '@privy-io/react-auth/solana';
import { Connection, Transaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { base58 } from '@scure/base';
import { AlertCircle, ChevronDown, ChevronUp, Loader2, Send, ShieldCheck, WalletCards } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { isPrivyConfigured } from '../../app/integrations/privy';
import type { CuratorContractSimulation, RouteActionResult } from '../../app/types';
import { getSquadsConfig, isPublicCuratorRuntimeConfigLoaded, loadPublicCuratorRuntimeConfig } from '../../chain/contracts/runtime';
import { describePreparedCuratorAction } from '../../chain/transactionReview';
import { loadLiveRbacState, type LiveRbacState } from '../../chain/rbacState';
import { prepareRealCuratorTransaction, refreshOraclePrices, type PreparedCuratorTransaction } from '../../chain/transactionClient';
import type { SquadsProposalRef } from '../../chain/squadsProposal';
import { completeSignedTransaction, singleTransactionForApproval, transactionNonceAccount } from '../../chain/walletSignature';
import { observeNonce, observeSignature } from '../../chain/nonceObservation';
import { canRebuild, outcomeMessage, resolveOutcome, shouldKeepPolling, type Outcome } from '../../chain/nonceOutcome';
import { forgetPendingTransaction, readPendingTransaction, rememberPendingTransaction, type PendingTransaction } from '../../chain/pendingTransactions';
import { curatorSubmissions, transactionSubmissionKeys } from './transactionSubmission';
import { TransactionOutcomeMessage, TransactionStepProgress } from './TransactionStatus';
import TransactionPreviewPanel from './TransactionPreviewPanel';
import { OperationReviewModal } from './OperationReviewModal';
import SolanaAddressLink from './SolanaAddressLink';
import { SquadsProposalProgress } from './SquadsProposalProgress';
import {
  approvalProviderName,
  transactionContextKey,
  transactionOutcome,
  transactionStepIsActive,
  transactionStepStatusLabel,
  type TransactionStepState,
  type TransactionStepStatus,
} from './transactionFeedback';

export interface TransactionConfirmation {
  action: string;
  confirmedAt: string;
  label: string;
  signature: string;
  transactionCount: number;
}

export interface SubmitConfirmation {
  children: ReactNode;
  confirmLabel?: string;
  description?: string;
  title: string;
}

interface PrivyTransactionPanelProps {
  simulation: CuratorContractSimulation;
  sessionWalletAddress: string;
  onWalletAddressChange: (walletAddress: string) => void;
  onConfirmed?: (confirmation: TransactionConfirmation) => void;
  onBusyChange?: (busy: boolean) => void;
  simplified?: boolean;
  submitDisabled?: boolean;
  submitConfirmation?: SubmitConfirmation;
  submitLabel?: string;
  syncSession?: boolean;
  variant?: 'full' | 'compact' | 'inline';
}

/**
 * How often to ask the chain what became of a transaction the wait gave up on.
 *
 * Slow on purpose: the answer can be minutes away, and each round is two RPC reads.
 */
const OUTCOME_POLL_INTERVAL_MS = 20_000;

function shortAddress(value: string) {
  if (!value) return 'Not connected';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function privySolanaChain(rpcUrl: string): 'solana:mainnet' | 'solana:devnet' {
  return rpcUrl.toLowerCase().includes('mainnet') ? 'solana:mainnet' : 'solana:devnet';
}

function actionSteps(action: PreparedCuratorTransaction) {
  return action.steps?.length ? action.steps : [{ label: action.label, description: action.description, transaction: action.transaction }];
}

function transactionStepStates(action: PreparedCuratorTransaction): TransactionStepState[] {
  return actionSteps(action).map((step) => ({
    label: step.label,
    description: step.description,
    status: 'pending',
  }));
}

function panelClassName(variant: PrivyTransactionPanelProps['variant']) {
  if (variant === 'inline') return 'contents';
  return variant === 'compact' ? 'border-t border-[#eeeeee] pt-4' : 'rounded-[12px] border border-[#dddddd] bg-[#fbfbfb] p-4';
}

function SubmitConfirmationModal({
  confirmation,
  provider,
  onClose,
  onConfirm,
}: {
  confirmation: SubmitConfirmation;
  provider: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <OperationReviewModal title={confirmation.title} description={confirmation.description} onClose={onClose}>
      <div className='grid gap-4'>
        {confirmation.children}
        <div className='flex flex-col-reverse gap-2 border-t border-[#e4e4e4] pt-4 sm:flex-row sm:justify-end'>
          <Button
            type='button'
            variant='outline'
            onClick={onClose}
            className='h-10 rounded-[8px] border-[#cfcfcf] px-4 text-[13px] font-semibold text-[#333333]'
          >
            Cancel
          </Button>
          <Button type='button' onClick={onConfirm} className='h-10 rounded-[8px] bg-[#ff5637] px-4 text-[13px] font-semibold text-white hover:bg-[#ed3d2d]'>
            <Send size={15} aria-hidden='true' />
            {confirmation.confirmLabel ?? `Send to ${provider}`}
          </Button>
        </div>
      </div>
    </OperationReviewModal>
  );
}

function SetupPanel({
  loading = false,
  sessionWalletAddress,
  variant = 'full',
}: {
  loading?: boolean;
  sessionWalletAddress: string;
  variant?: PrivyTransactionPanelProps['variant'];
}) {
  if (loading) {
    return (
      <div role='status' className='flex items-center gap-2 py-3 text-[13px] text-[#777777]'>
        <Loader2 size={15} className='motion-safe:animate-spin' aria-hidden='true' />
        Loading wallet…
      </div>
    );
  }

  return (
    <section className={panelClassName(variant)}>
      <div className='flex flex-col gap-3 md:flex-row md:items-start md:justify-between'>
        <div>
          <h2 className='m-0 text-[16px] font-semibold text-[#111111]'>Curator wallet</h2>
          <p className='m-0 mt-1 text-[13px] leading-5 text-[#777777]'>Wallet approvals are not configured.</p>
        </div>
        <span className='rounded-full bg-[#eeeeee] px-3 py-1 text-[12px] font-semibold text-[#555555]'>{shortAddress(sessionWalletAddress)}</span>
      </div>
    </section>
  );
}

export default function PrivyTransactionPanel({
  onBusyChange,
  onConfirmed,
  onWalletAddressChange,
  sessionWalletAddress,
  simulation,
  simplified = false,
  submitDisabled = false,
  submitConfirmation,
  submitLabel,
  syncSession = true,
  variant = 'full',
}: PrivyTransactionPanelProps) {
  const [configChecked, setConfigChecked] = useState(isPublicCuratorRuntimeConfigLoaded);

  useEffect(() => {
    let active = true;
    loadPublicCuratorRuntimeConfig()
      .catch(() => null)
      .finally(() => {
        if (active) setConfigChecked(true);
      });

    return () => {
      active = false;
    };
  }, []);

  if (!configChecked) {
    return <SetupPanel loading sessionWalletAddress={sessionWalletAddress} variant={variant} />;
  }

  if (isPrivyConfigured()) {
    return (
      <LivePrivyTransactionPanel
        onBusyChange={onBusyChange}
        onWalletAddressChange={onWalletAddressChange}
        onConfirmed={onConfirmed}
        sessionWalletAddress={sessionWalletAddress}
        simulation={simulation}
        simplified={simplified}
        submitDisabled={submitDisabled}
        submitConfirmation={submitConfirmation}
        submitLabel={submitLabel}
        syncSession={syncSession}
        variant={variant}
      />
    );
  }

  return <SetupPanel sessionWalletAddress={sessionWalletAddress} variant={variant} />;
}

function LivePrivyTransactionPanel({
  onBusyChange,
  onConfirmed,
  onWalletAddressChange,
  sessionWalletAddress,
  simulation,
  simplified = false,
  submitDisabled = false,
  submitConfirmation,
  submitLabel,
  syncSession = true,
  variant = 'full',
}: PrivyTransactionPanelProps) {
  const walletFetcher = useFetcher<RouteActionResult>();
  const { authenticated, connectWallet, linkWallet, login, ready, user } = usePrivy();
  const { createWallet } = useCreateWallet();
  const { ready: walletsReady, wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const [status, setStatus] = useState<'idle' | 'creating-wallet' | 'preparing' | 'sending'>('idle');
  const [message, setMessage] = useState('');
  const [messageKind, setMessageKind] = useState<'notice' | 'failed'>('notice');
  // An attempt whose outcome is not yet known — from this session, or from one that
  // ended with the page being closed.
  const [pendingTransaction, setPendingTransaction] = useState<PendingTransaction | null>(null);
  const [resolvedOutcome, setResolvedOutcome] = useState<Outcome | null>(null);
  const [preparedAction, setPreparedAction] = useState<PreparedCuratorTransaction | null>(null);
  // Kept after the submission clears everything else: the operation has not
  // happened yet, and this is the only handle on the proposal that says so.
  const [submittedProposal, setSubmittedProposal] = useState<SquadsProposalRef | null>(null);
  const [transactionSteps, setTransactionSteps] = useState<TransactionStepState[] | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const submissionInFlight = useRef(false);
  const onBusyChangeRef = useRef(onBusyChange);
  const [liveRbacState, setLiveRbacState] = useState<LiveRbacState | null>(null);
  const [chainError, setChainError] = useState('');
  // The multisig THIS operation is proposed to, or null where it is signed
  // directly. Looked up per instruction because that is how signers are configured:
  // a multisig-routed pause sits beside a custody-signed config change, and the two
  // can be different multisigs — one per time lock.
  const squads = useMemo(() => getSquadsConfig(simulation.instructionName), [simulation.instructionName]);
  // The permission is read for this instruction's own discriminator, so it matching
  // the configured vault PDA is what confirms config and chain agree about who
  // executes it.
  const operationUsesSquads = Boolean(squads && liveRbacState?.nextAction === 'execute-proxy' && liveRbacState.vaultAuthority.permission === squads.vault);
  const requiredApprovalWallet = useMemo(() => {
    if (liveRbacState?.nextAction === 'execute-proxy') {
      // Under a multisig, rbac grants to the vault PDA — an address nobody can
      // connect a wallet as. What gets signed here is the proposal, and the
      // proposer signs that. Without this the panel asks for a signature from a
      // PDA and stays blocked for ever.
      if (operationUsesSquads && squads) {
        return squads.proposer;
      }
      return liveRbacState.vaultAuthority.permission;
    }
    return simulation.authorization.approvals[0]?.wallet ?? '';
  }, [liveRbacState, operationUsesSquads, simulation.authorization.approvals, squads]);
  const selectedWallet = useMemo(() => {
    if (requiredApprovalWallet) {
      return wallets.find((wallet) => wallet.address === requiredApprovalWallet);
    }
    return wallets.length === 1 ? wallets[0] : undefined;
  }, [requiredApprovalWallet, wallets]);
  const walletAddress = selectedWallet?.address ?? '';
  const provider = approvalProviderName(selectedWallet?.standardWallet.name);
  const contextKey = transactionContextKey(simulation, walletAddress);
  const submissionKeys = transactionSubmissionKeys(simulation, walletAddress);
  const requestPending = useSyncExternalStore(
    curatorSubmissions.subscribe,
    () => curatorSubmissions.isPending(submissionKeys),
    () => false
  );
  const previousContextKey = useRef(contextKey);
  const outcome = transactionOutcome(transactionSteps);
  const walletMatchesApproval = Boolean(walletAddress && requiredApprovalWallet && walletAddress === requiredApprovalWallet);
  const connection = useMemo(() => new Connection(simulation.rpcUrl, 'confirmed'), [simulation.rpcUrl]);
  const isLocalnet = simulation.rpcUrl.includes('127.0.0.1') || simulation.rpcUrl.includes('localhost');
  // An attempt that can still land blocks the button. Rebuilding while the first one
  // is in flight is what leaves the settlement record disagreeing with the chain — and
  // it is exactly what an operator does when told, wrongly, that it failed.
  const awaitingOutcome = Boolean(pendingTransaction) && !canRebuild(resolvedOutcome ?? { kind: 'unknown' });
  const isBusy = status !== 'idle' || walletFetcher.state !== 'idle' || requestPending || awaitingOutcome;
  const chainReady = Boolean(liveRbacState?.canReview);
  const transactionPreviews = useMemo(() => (preparedAction ? describePreparedCuratorAction(preparedAction) : []), [preparedAction]);
  const canInspectAttempt = Boolean(preparedAction && transactionSteps?.some((step) => step.status !== 'pending'));
  const signerReady = walletMatchesApproval && chainReady;
  const activeTransactionStepIndex = transactionSteps?.findIndex(transactionStepIsActive) ?? -1;
  const activeTransactionStep = activeTransactionStepIndex >= 0 ? transactionSteps?.[activeTransactionStepIndex] : undefined;
  const submitButtonLabel = awaitingOutcome
    ? 'Checking the last attempt…'
    : status === 'sending' && activeTransactionStep && transactionSteps
      ? transactionStepStatusLabel(activeTransactionStep.status, provider)
      : status === 'sending'
        ? 'Preparing transaction…'
        : requestPending
          ? 'Approval already in progress'
          : (submitLabel ?? `Send to ${provider}`);
  const isInline = variant === 'inline';

  const refreshLiveRbacState = async () => {
    setChainError('');
    const nextState = await loadLiveRbacState(connection, simulation);
    setLiveRbacState(nextState);
    return nextState;
  };

  useEffect(() => {
    onWalletAddressChange(walletAddress);
  }, [onWalletAddressChange, walletAddress]);

  // The tracker follows the verdict: leaving it on "Confirmation unknown" after the
  // chain has answered is the same wrong report this exists to remove.
  const updateResolvedStep = (verdict: Outcome) => {
    const status: TransactionStepStatus =
      verdict.kind === 'confirmed' ? 'confirmed' : verdict.kind === 'failed' || verdict.kind === 'dead' ? 'failed' : 'unknown';
    setTransactionSteps((current) => current?.map((step, index) => (index === 0 ? { ...step, status, updatedAt: new Date().toISOString() } : step)) ?? current);
  };

  // What a reload used to lose. An unresolved attempt is picked back up by the
  // operation it belongs to, which is all a freshly opened page knows about itself.
  useEffect(() => {
    setResolvedOutcome(null);
    setPendingTransaction(readPendingTransaction(contextKey));
  }, [contextKey]);

  // Ask the chain until it answers. Both readings are needed: the signature settles it
  // whenever it is found, and the nonce is what turns a silent transaction from "not
  // yet" into "never" — without it this would wait for ever on one that cannot land.
  useEffect(() => {
    if (!pendingTransaction) return undefined;
    let cancelled = false;

    const resolve = async () => {
      const [signature, nonce] = await Promise.all([observeSignature(connection, pendingTransaction.signature), observeNonce(connection, pendingTransaction)]);
      if (cancelled) return;

      const verdict = resolveOutcome({
        signature,
        nonce,
        now: Math.floor(Date.now() / 1000),
        expiresAt: pendingTransaction.expiresAt,
      });
      setResolvedOutcome(verdict);
      setMessage(outcomeMessage(verdict));
      setMessageKind(verdict.kind === 'confirmed' || verdict.kind === 'pending' ? 'notice' : 'failed');
      updateResolvedStep(verdict);

      if (!shouldKeepPolling(verdict)) {
        // Settled, one way or the other: it is no longer outstanding.
        forgetPendingTransaction(contextKey);
        setPendingTransaction(null);
      }
    };

    void resolve();
    // Slowly: this is a transaction that may take minutes, and every round is two RPC
    // reads. Nothing is lost by asking less often than a confirmation poll would.
    const timer = window.setInterval(() => {
      if (!cancelled) void resolve();
    }, OUTCOME_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connection, contextKey, pendingTransaction]);

  useEffect(() => {
    onBusyChangeRef.current = onBusyChange;
  }, [onBusyChange]);

  useEffect(() => {
    if (status !== 'sending' && !requestPending) return;
    onBusyChangeRef.current?.(true);
    return () => onBusyChangeRef.current?.(false);
  }, [status, requestPending]);

  useEffect(() => {
    let cancelled = false;
    setChainError('');

    loadLiveRbacState(connection, simulation)
      .then((nextState) => {
        if (!cancelled) setLiveRbacState(nextState);
      })
      .catch((error) => {
        if (cancelled) return;
        setLiveRbacState(null);
        setChainError(error instanceof Error ? error.message : 'Unable to read RBAC state.');
      });

    return () => {
      cancelled = true;
    };
  }, [connection, simulation]);

  useEffect(() => {
    if (submissionInFlight.current || previousContextKey.current === contextKey) return;
    previousContextKey.current = contextKey;
    setPreparedAction(null);
    setTransactionSteps(null);
    setShowPreview(false);
    setConfirmationOpen(false);
    setMessage('');
    setMessageKind('notice');
    // One operation's proposal must not stay on screen against another.
    setSubmittedProposal(null);
  }, [contextKey, status]);

  useEffect(() => {
    if (!syncSession || !ready || !authenticated || !walletAddress || walletAddress === sessionWalletAddress) {
      return;
    }

    walletFetcher.submit(
      {
        _intent: 'wallet-login',
        walletAddress,
        privyUserId: user?.id ?? '',
      },
      { method: 'post', action: '/access' }
    );
  }, [authenticated, ready, sessionWalletAddress, syncSession, user?.id, walletAddress, walletFetcher]);

  const openPrivyWallet = async () => {
    setMessage('');
    setMessageKind('notice');

    if (!walletAddress) {
      const options = {
        walletChainType: 'solana-only' as const,
        walletList: ['phantom', 'detected_solana_wallets', 'wallet_connect_qr_solana'] as Array<
          'phantom' | 'detected_solana_wallets' | 'wallet_connect_qr_solana'
        >,
        description: 'Connect the Solana wallet used for curator approvals.',
      };
      if (authenticated) {
        linkWallet(options);
      } else {
        connectWallet(options);
      }
      return;
    }

    setMessage(walletMatchesApproval ? 'Signer wallet is ready.' : `Use the required signer ${shortAddress(requiredApprovalWallet)} for this approval.`);
  };

  const createEmbeddedWallet = async () => {
    setMessage('');
    setMessageKind('notice');

    if (!authenticated) {
      login({
        loginMethods: ['wallet', 'email'],
        walletChainType: 'solana-only',
      });
      return;
    }

    setStatus('creating-wallet');
    try {
      const result = await createWallet();
      onWalletAddressChange(result.wallet.address);
      setMessage(`Wallet ready: ${shortAddress(result.wallet.address)}.`);
    } catch (error) {
      setMessageKind('failed');
      const messageText = error instanceof Error ? error.message : 'Unable to create a wallet.';
      setMessage(messageText.includes('already') ? 'A Privy wallet already exists. Use Connect to load it.' : messageText);
    } finally {
      setStatus('idle');
    }
  };

  const prepareNextTransaction = async ({ fresh = false }: { fresh?: boolean } = {}) => {
    const nextState = liveRbacState ?? (await refreshLiveRbacState());
    if (!fresh && preparedAction?.action === nextState.nextAction) {
      return preparedAction;
    }
    if (preparedAction) {
      setPreparedAction(null);
    }
    if (!nextState.canReview) {
      throw new Error(nextState.reason);
    }
    const nextPreparedAction = await prepareRealCuratorTransaction(walletAddress, simulation, nextState);
    setPreparedAction(nextPreparedAction);
    setTransactionSteps(transactionStepStates(nextPreparedAction));
    return nextPreparedAction;
  };

  const previewNextTransaction = async () => {
    if (canInspectAttempt) {
      setShowPreview((current) => !current);
      return;
    }
    if (showPreview) {
      setShowPreview(false);
      return;
    }
    if (!selectedWallet || !walletAddress) {
      setMessage('Connect a Solana wallet before previewing.');
      return;
    }
    if (!walletMatchesApproval) {
      setMessage(`This action requires the signer wallet ${shortAddress(requiredApprovalWallet)}.`);
      return;
    }

    setStatus('preparing');
    setMessage('');
    setMessageKind('notice');
    try {
      await prepareNextTransaction({ fresh: true });
      setShowPreview(true);
    } catch (error) {
      setMessageKind('failed');
      setMessage(error instanceof Error ? error.message : 'Unable to prepare the transaction preview.');
    } finally {
      setStatus('idle');
    }
  };

  const signAndSend = async () => {
    if (submissionInFlight.current) return;
    submissionInFlight.current = true;
    let releaseSubmission: (() => void) | null = null;
    let releaseNonce: (() => void) | null = null;
    const attemptId = crypto.randomUUID();
    let submissionMayHaveLanded = false;
    const updateStep = (stepStatus: TransactionStepStatus, signature?: string) => {
      const updatedAt = new Date().toISOString();
      console.info('[curator-transaction]', {
        attemptId,
        instruction: simulation.instructionName,
        wallet: walletAddress,
        chain: isLocalnet ? 'localnet' : privySolanaChain(simulation.rpcUrl),
        step: 1,
        status: stepStatus,
        signature,
        updatedAt,
      });
      setTransactionSteps(
        (current) =>
          current?.map((step, index) => (index === 0 ? { ...step, status: stepStatus, updatedAt, ...(signature ? { signature } : {}) } : step)) ?? current
      );
    };
    try {
      if (!selectedWallet || !walletAddress) {
        setMessage('Connect a Solana wallet before sending.');
        return;
      }
      if (!walletMatchesApproval) {
        setMessage(`This action requires the signer wallet ${shortAddress(requiredApprovalWallet)}.`);
        return;
      }

      releaseSubmission = curatorSubmissions.acquire(submissionKeys);
      if (!releaseSubmission) {
        setMessageKind('notice');
        setMessage('An approval for this request is already in progress.');
        return;
      }

      setStatus('sending');
      setMessage('');
      setMessageKind('notice');
      setTransactionSteps(null);
      const nextPreparedAction = await prepareNextTransaction({ fresh: true });
      setPreparedAction(nextPreparedAction);
      const step = singleTransactionForApproval(nextPreparedAction);
      setTransactionSteps(transactionStepStates(nextPreparedAction));
      const nonceAccount = transactionNonceAccount(step.transaction);
      if (nonceAccount) {
        releaseNonce = curatorSubmissions.acquire([JSON.stringify(['nonce', simulation.rpcUrl, nonceAccount])]);
        if (!releaseNonce) {
          throw new Error('Another transaction is using this signing nonce. Wait for it to finish before requesting approval.');
        }
      }
      const preparedSignature = Transaction.from(Buffer.from(step.transaction)).signature;
      console.info('[curator-transaction]', {
        attemptId,
        instruction: simulation.instructionName,
        nonceAccount,
        preparedTransactionId: preparedSignature ? base58.encode(preparedSignature) : undefined,
        requestKeys: submissionKeys,
        status: 'prepared',
        updatedAt: new Date().toISOString(),
      });
      updateStep('awaiting-approval');
      const result = await signTransaction({
        transaction: step.transaction,
        wallet: selectedWallet,
        chain: privySolanaChain(simulation.rpcUrl),
        options: {
          uiOptions: {
            description: step.description,
            buttonText: 'Request approval',
          },
        },
      });
      if (result?.signedTransaction?.length) updateStep('signed');
      const signedTransaction = completeSignedTransaction(step.transaction, result?.signedTransaction, walletAddress);

      // The vault prices this through a CPI when the transaction lands, and
      // rejects a feed older than its staleness threshold. Approval can take
      // hours, so refresh here — after signing, before submitting — rather than
      // at prepare time, where the report would be as old as the approval took.
      // Awaited deliberately: submitting first would defeat the point.
      if (nextPreparedAction.priceSensitive) {
        updateStep('refreshing-prices');
        const refreshed = await refreshOraclePrices();
        if (refreshed === null) {
          // No Chainlink credentials here, so there is nothing to refresh. Say
          // so rather than failing: the vault still prices from whatever the
          // wrapper holds, which is how this worked before the refresh existed.
          setMessage('Oracle refresh is not configured here — submitting without it.');
        } else if (refreshed.length && refreshed.every((feed) => feed.status === 'skipped')) {
          // Configured, but no wrapper was a Chainlink stream cache. A 200 with
          // nothing refreshed must not read as a refresh: the price the vault
          // prices against is whatever was already cached.
          setMessage('No refreshable Chainlink feed — submitting against the cached price.');
        }
      }

      // Keep the transaction ID even if the RPC accepts the submission but its response is lost.
      const transactionSignature = Transaction.from(Buffer.from(signedTransaction)).signature;
      const expectedSignature = transactionSignature ? base58.encode(transactionSignature) : undefined;
      updateStep('submitting', expectedSignature);
      submissionMayHaveLanded = true;
      const signature = await connection.sendRawTransaction(signedTransaction, { skipPreflight: isLocalnet });
      // Written down before the wait, not after it: everything needed to find out what
      // happened has to survive the operator reloading an unresolved page.
      rememberPendingTransaction(contextKey, {
        signature,
        nonceAccount,
        nonceValue: Transaction.from(Buffer.from(step.transaction)).recentBlockhash ?? null,
        expiresAt: nextPreparedAction.expiresAt ?? null,
        instruction: simulation.instructionName,
        submittedAt: new Date().toISOString(),
      });
      updateStep('confirming', signature);
      const confirmation = await connection.confirmTransaction(signature, 'confirmed');
      submissionMayHaveLanded = false;
      if (confirmation.value.err) {
        throw new Error(`Transaction ${shortAddress(signature)} failed: ${JSON.stringify(confirmation.value.err)}`);
      }
      updateStep('confirmed', signature);
      forgetPendingTransaction(contextKey);

      const proposal = nextPreparedAction.squadsProposal ?? null;
      setSubmittedProposal(proposal);
      setMessage(
        proposal
          ? // The transaction is confirmed, but all it did was open a proposal that still
            // needs approving and executing — so "confirmed" alone would be read as done.
            `${nextPreparedAction.label} proposed to the multisig. It runs once members approve and execute it.`
          : `${nextPreparedAction.label} confirmed.`
      );
      setPreparedAction(null);
      setShowPreview(false);
      // A read failure after confirmation must not turn a successful transaction into a failure.
      await refreshLiveRbacState().catch((error) => {
        setChainError(error instanceof Error ? error.message : 'Unable to refresh permissions after confirmation.');
      });
      try {
        onConfirmed?.({
          action: nextPreparedAction.action,
          confirmedAt: new Date().toISOString(),
          label: nextPreparedAction.label,
          signature,
          transactionCount: 1,
        });
      } catch (error) {
        setChainError(error instanceof Error ? error.message : 'Unable to refresh the view after confirmation.');
      }
    } catch (error) {
      setMessageKind('failed');
      updateStep(submissionMayHaveLanded ? 'unknown' : 'failed');
      const detail = error instanceof Error ? error.message : 'Wallet transaction could not be sent.';
      setMessage(submissionMayHaveLanded ? detail : `Transaction failed: ${detail}`);
      if (!submissionMayHaveLanded) {
        // It never reached the network, so there is nothing outstanding to resolve.
        forgetPendingTransaction(contextKey);
      } else {
        // Waiting timed out, which for a durable nonce says nothing about the outcome.
        // The resolver keeps asking the chain until it can answer.
        setPendingTransaction(readPendingTransaction(contextKey));
      }
    } finally {
      releaseNonce?.();
      releaseSubmission?.();
      submissionInFlight.current = false;
      setStatus('idle');
    }
  };

  const handleSubmit = () => {
    if (submitConfirmation) {
      setConfirmationOpen(true);
      return;
    }
    void signAndSend();
  };

  return (
    <>
      <section className={panelClassName(variant)}>
        <div className='grid gap-4'>
          <div className={`flex gap-2 ${isInline ? 'flex-wrap items-center justify-end' : 'flex-col lg:flex-row lg:items-center lg:justify-between'}`}>
            {!isInline ? (
              <div className='flex min-w-0 items-center gap-3'>
                <span className='grid size-10 shrink-0 place-items-center rounded-full bg-[#fff0ec] text-[#ff5637]'>
                  <ShieldCheck size={20} aria-hidden='true' />
                </span>
                <div className='min-w-0'>
                  <h2 className='m-0 text-[16px] font-semibold text-[#111111]'>{provider} approval</h2>
                  {!simplified ? (
                    <SolanaAddressLink
                      address={requiredApprovalWallet || walletAddress || sessionWalletAddress}
                      className='mt-1 truncate font-mono text-[12px] text-[#777777]'
                      title={requiredApprovalWallet || walletAddress || sessionWalletAddress || 'Connect the required signer'}
                    >
                      {requiredApprovalWallet || walletAddress || sessionWalletAddress || 'Connect the required signer'}
                    </SolanaAddressLink>
                  ) : null}
                </div>
                <span
                  className={`hidden shrink-0 rounded-full px-3 py-1 text-[12px] font-semibold sm:inline-flex ${
                    signerReady ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                  }`}
                >
                  {signerReady ? 'Permission verified' : chainReady ? 'Connect required signer' : 'Checking permission'}
                </span>
              </div>
            ) : null}

            <div className='flex flex-wrap gap-2 lg:justify-end'>
              {!walletAddress ? (
                <Button type='button' variant='outline' onClick={() => void openPrivyWallet()} disabled={!ready || isBusy} className='h-10 rounded-[8px]'>
                  <WalletCards size={15} aria-hidden='true' />
                  Connect DFNS
                </Button>
              ) : null}
              {authenticated && walletsReady && wallets.length === 0 ? (
                <Button type='button' variant='outline' onClick={() => void createEmbeddedWallet()} disabled={isBusy} className='h-10 rounded-[8px]'>
                  {status === 'creating-wallet' ? (
                    <Loader2 className='animate-spin' size={15} aria-hidden='true' />
                  ) : (
                    <WalletCards size={15} aria-hidden='true' />
                  )}
                  Create wallet
                </Button>
              ) : null}
              {!simplified || preparedAction ? (
                <Button
                  type='button'
                  variant='outline'
                  aria-expanded={showPreview}
                  onClick={() => void previewNextTransaction()}
                  disabled={!canInspectAttempt && (!walletAddress || !walletMatchesApproval || !chainReady || isBusy)}
                  className='h-10 rounded-[8px]'
                >
                  {status === 'preparing' ? (
                    <Loader2 className='animate-spin' size={15} aria-hidden='true' />
                  ) : showPreview ? (
                    <ChevronUp size={15} aria-hidden='true' />
                  ) : (
                    <ChevronDown size={15} aria-hidden='true' />
                  )}
                  {showPreview ? 'Hide details' : 'Transaction details'}
                </Button>
              ) : null}
              <Button
                type='button'
                onClick={handleSubmit}
                disabled={submitDisabled || !signerReady || isBusy}
                className={`h-10 rounded-[8px] bg-[#ff5637] px-4 text-white hover:bg-[#ed3d2d] ${isInline ? 'w-full sm:w-auto sm:min-w-[12rem] disabled:cursor-not-allowed disabled:bg-[#eeeeee] disabled:text-[#aaaaaa] disabled:opacity-100' : ''}`}
              >
                {status === 'sending' ? <Loader2 className='animate-spin' size={15} aria-hidden='true' /> : <Send size={15} aria-hidden='true' />}
                {submitButtonLabel}
              </Button>
            </div>
          </div>

          <TransactionStepProgress steps={transactionSteps} rpcUrl={simulation.rpcUrl} provider={provider} />

          {submittedProposal ? <SquadsProposalProgress proposal={submittedProposal} /> : null}

          {operationUsesSquads && !submittedProposal ? (
            <p className='m-0 flex items-start gap-2 rounded-[8px] bg-blue-50 px-3 py-2 text-[12px] leading-5 text-blue-900'>
              <ShieldCheck className='mt-0.5 shrink-0' size={14} aria-hidden='true' />
              Signing here proposes this operation to the multisig. It is carried out later, once members approve and execute it in the Squads app.
            </p>
          ) : null}

          {chainError || (!signerReady && liveRbacState?.reason) ? (
            <p className='m-0 flex items-start gap-2 rounded-[8px] bg-amber-50 px-3 py-2 text-[12px] leading-5 text-amber-800'>
              <AlertCircle className='mt-0.5 shrink-0' size={14} aria-hidden='true' />
              {chainError || liveRbacState?.reason}
            </p>
          ) : null}

          {showPreview ? <TransactionPreviewPanel previews={transactionPreviews} /> : null}

          <TransactionOutcomeMessage
            inline={isInline}
            message={outcome === 'confirmed' ? undefined : message}
            secondaryMessage={walletFetcher.data?.message}
            outcome={outcome === 'notice' ? messageKind : outcome}
          />
        </div>
      </section>
      {confirmationOpen && submitConfirmation ? (
        <SubmitConfirmationModal
          confirmation={submitConfirmation}
          provider={provider}
          onClose={() => setConfirmationOpen(false)}
          onConfirm={() => {
            setConfirmationOpen(false);
            void signAndSend();
          }}
        />
      ) : null}
    </>
  );
}
