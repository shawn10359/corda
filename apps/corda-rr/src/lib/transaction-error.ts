export function isBlockhashExpiredError(e: unknown): boolean {
  if (!(e instanceof Error)) {
    return false;
  }
  // web3.js's SendTransactionError constructor always sets
  // `transactionMessage`/`transactionLogs` as own properties
  if ('transactionMessage' in e && 'transactionLogs' in e && /blockhash not found/i.test(e.message)) {
    return true;
  }
  return false;
}

// EIP-1193 "user rejected request". Phantom and the other Solana wallets
// reuse it, and Privy passes the wallet's error through unchanged.
const USER_REJECTED_CODE = 4001;

/** True when the investor declined the request in their wallet, which is a
 *  cancellation rather than a failure: nothing was signed or sent. */
export function isUserRejectedError(e: unknown): boolean {
  if (!(e instanceof Error)) {
    return false;
  }
  if ('code' in e && e.code === USER_REJECTED_CODE) {
    return true;
  }
  return /user rejected|rejected the request|user denied|user cancell?ed/i.test(e.message);
}

export const USER_CANCELLED_MESSAGE = 'You cancelled the request in your wallet. No funds were moved.';

export const NETWORK_DELAY_MESSAGE = 'We could not reach the network to submit your transaction. ' + 'Nothing was sent and no funds moved. Click Try Again.';

/** The send failed for a network reason the investor did not cause (RPC lag or
 *  an RPC error), so the approval-timeout copy would wrongly blame a slow approval. */
export class NetworkDelayError extends Error {
  constructor() {
    super(NETWORK_DELAY_MESSAGE);
    this.name = 'NetworkDelayError';
  }
}

export type TransactionAction = 'deposit' | 'redemption';

/** True when the vault rejected the transaction because its compliance attestation
 *  expired, which is the only thing that expires a durable-nonce transaction: the
 *  investor took longer to approve than the attestation lasts. */
export function isApprovalExpiredError(e: unknown): boolean {
  if (!(e instanceof Error)) {
    return false;
  }
  // web3.js's SendTransactionError keeps the program logs; its message carries the last few.
  const logs = 'transactionLogs' in e && Array.isArray(e.transactionLogs) ? e.transactionLogs.join('\n') : '';
  return /Error Code: AttestationExpired\b/.test(`${e.message}\n${logs}`);
}

/** No time is given: a durable-nonce transaction stays landable until its
 *  compliance attestation expires, at least 30 minutes after the build. */
export const WALLET_APPROVAL_PROMPT = 'Approve in your wallet';

export const APPROVAL_TIMED_OUT_TITLE = 'Approval timed out';

export function approvalTimedOutMessage(action: TransactionAction): string {
  const subject = action === 'deposit' ? 'Deposits' : 'Redemptions';
  return `${subject} must be approved in your wallet before they expire. ` + 'Nothing was sent and no funds moved. Click Try Again.';
}

/** Heading for the failed step, or undefined to keep the default. */
export function getDisplayTitleForTransactionError(error: Error): string | undefined {
  return isApprovalExpiredError(error) ? APPROVAL_TIMED_OUT_TITLE : undefined;
}

export function getDisplayMessageForTransactionError(error: Error, action: TransactionAction): string {
  if (isUserRejectedError(error)) {
    return USER_CANCELLED_MESSAGE;
  }
  if (isApprovalExpiredError(error)) {
    return approvalTimedOutMessage(action);
  }
  return error.message;
}
