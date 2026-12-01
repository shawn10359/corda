import { describe, expect, it } from 'vitest';
import {
  APPROVAL_TIMED_OUT_TITLE,
  NETWORK_DELAY_MESSAGE,
  NetworkDelayError,
  USER_CANCELLED_MESSAGE,
  WALLET_APPROVAL_PROMPT,
  approvalTimedOutMessage,
  getDisplayMessageForTransactionError,
  getDisplayTitleForTransactionError,
  isApprovalExpiredError,
  isBlockhashExpiredError,
  isUserRejectedError,
} from '@/lib/transaction-error';

// The shape web3.js's SendTransactionError gives a preflight rejection.
function blockhashNotFound() {
  return Object.assign(new Error('Simulation failed. \nMessage: Transaction simulation failed: Blockhash not found.'), {
    transactionMessage: 'Transaction simulation failed: Blockhash not found',
    transactionLogs: [],
  });
}

// The shape web3.js's SendTransactionError gives the vault rejecting an expired attestation.
function attestationExpired() {
  const log = 'Program log: AnchorError occurred. Error Code: AttestationExpired. Error Number: 6025. ' + 'Error Message: Attestation has expired.';
  return Object.assign(
    new Error(
      'Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 2: ' + `custom program error: 0x1789. \nLogs: \n["${log}"].`
    ),
    {
      transactionMessage: 'Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1789',
      transactionLogs: [log],
    }
  );
}

describe('isUserRejectedError', () => {
  it('recognises the EIP-1193 user-rejected code', () => {
    const error = Object.assign(new Error('anything'), { code: 4001 });
    expect(isUserRejectedError(error)).toBe(true);
  });

  it.each(['User rejected the request.', 'User rejected the transaction', 'The user denied the signature request', 'User cancelled'])(
    'recognises the wallet message %j',
    (message) => {
      expect(isUserRejectedError(new Error(message))).toBe(true);
    }
  );

  it.each(['Transaction rejected by RPC', 'Wallet signing failed', 'Transaction failed: insufficient funds or network error'])(
    'leaves the real failure %j alone',
    (message) => {
      expect(isUserRejectedError(new Error(message))).toBe(false);
    }
  );

  it('ignores a non-rejection code and non-errors', () => {
    expect(isUserRejectedError(Object.assign(new Error('boom'), { code: -32603 }))).toBe(false);
    expect(isUserRejectedError('User rejected the request.')).toBe(false);
    expect(isUserRejectedError(undefined)).toBe(false);
  });
});

describe('isBlockhashExpiredError', () => {
  it("recognises the RPC's blockhash-not-found rejection", () => {
    expect(isBlockhashExpiredError(blockhashNotFound())).toBe(true);
  });

  it('needs the SendTransactionError shape, not only the text', () => {
    expect(isBlockhashExpiredError(new Error('Blockhash not found'))).toBe(false);
  });
});

describe('isApprovalExpiredError', () => {
  it('recognises the vault rejecting an expired attestation', () => {
    expect(isApprovalExpiredError(attestationExpired())).toBe(true);
  });

  it('is false for a stale nonce or anything else', () => {
    expect(isApprovalExpiredError(blockhashNotFound())).toBe(false);
    expect(isApprovalExpiredError(new Error('network error'))).toBe(false);
  });
});

describe('approval copy', () => {
  it('states no time limit, since the attestation sets it', () => {
    expect(WALLET_APPROVAL_PROMPT).toBe('Approve in your wallet');
    expect(approvalTimedOutMessage('deposit')).not.toMatch(/\d/);
  });
});

describe('getDisplayTitleForTransactionError', () => {
  it('names an expired attestation as an approval timeout', () => {
    expect(getDisplayTitleForTransactionError(attestationExpired())).toBe(APPROVAL_TIMED_OUT_TITLE);
    expect(APPROVAL_TIMED_OUT_TITLE).toBe('Approval timed out');
  });

  it('keeps the default heading for other errors', () => {
    expect(getDisplayTitleForTransactionError(new Error('network error'))).toBeUndefined();
    expect(getDisplayTitleForTransactionError(new NetworkDelayError())).toBeUndefined();
    expect(getDisplayTitleForTransactionError(blockhashNotFound())).toBeUndefined();
  });
});

describe('getDisplayMessageForTransactionError', () => {
  it("replaces the wallet's rejection text with the cancellation message", () => {
    expect(getDisplayMessageForTransactionError(new Error('User rejected the request.'), 'deposit')).toBe(USER_CANCELLED_MESSAGE);
  });

  it('tells the investor a deposit expired before they approved it', () => {
    expect(getDisplayMessageForTransactionError(attestationExpired(), 'deposit')).toBe(
      'Deposits must be approved in your wallet before they expire. ' + 'Nothing was sent and no funds moved. Click Try Again.'
    );
  });

  it('words the timeout for a redemption', () => {
    expect(getDisplayMessageForTransactionError(attestationExpired(), 'redemption')).toBe(
      'Redemptions must be approved in your wallet before they expire. ' + 'Nothing was sent and no funds moved. Click Try Again.'
    );
  });

  it('does not blame the investor when the network failed', () => {
    expect(getDisplayMessageForTransactionError(new NetworkDelayError(), 'deposit')).toBe(NETWORK_DELAY_MESSAGE);
  });

  it('passes other errors through', () => {
    expect(getDisplayMessageForTransactionError(new Error('network error'), 'deposit')).toBe('network error');
  });
});
