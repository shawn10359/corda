import { PublicKey, SystemInstruction, SystemProgram, Transaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import type { PreparedCuratorTransaction, PreparedCuratorTransactionStep } from './transactionClient';

export function singleTransactionForApproval(action: PreparedCuratorTransaction): PreparedCuratorTransactionStep {
  if (action.steps && action.steps.length > 1) {
    throw new Error('The backend returned multiple transactions for one action. No wallet approval was requested.');
  }
  return action.steps?.[0] ?? { label: action.label, description: action.description, transaction: action.transaction };
}

export function transactionNonceAccount(bytes: Uint8Array): string | null {
  const first = Transaction.from(Buffer.from(bytes)).instructions[0];
  if (!first?.programId.equals(SystemProgram.programId) || SystemInstruction.decodeInstructionType(first) !== 'AdvanceNonceAccount') return null;
  return SystemInstruction.decodeNonceAdvance(first).noncePubkey.toBase58();
}

export function completeSignedTransaction(
  originalTransaction: Uint8Array,
  signedTransactionOrSignature: Uint8Array | undefined,
  walletAddress: string
): Uint8Array {
  if (!signedTransactionOrSignature?.length) {
    throw new Error('The wallet returned no signature. Check pending approvals before trying again.');
  }
  const original = Transaction.from(Buffer.from(originalTransaction));
  const transaction = signedTransactionOrSignature.length === 64 ? original : Transaction.from(Buffer.from(signedTransactionOrSignature));

  if (!transaction.serializeMessage().equals(original.serializeMessage())) {
    throw new Error('The wallet returned a different transaction than requested. Nothing was submitted.');
  }

  if (signedTransactionOrSignature.length === 64) {
    // Some sign-only WalletConnect wallets (including Dfns) return only the
    // raw Ed25519 signature. Reattach it to the transaction Privy asked the
    // wallet to sign before simulation or broadcast.
    transaction.addSignature(new PublicKey(walletAddress), Buffer.from(signedTransactionOrSignature));
  }

  const signer = transaction.signatures.find(({ publicKey }) => publicKey.toBase58() === walletAddress);
  if (!signer?.signature) {
    throw new Error(`The wallet response did not include a signature from ${walletAddress.slice(0, 8)}...${walletAddress.slice(-8)}.`);
  }

  try {
    return new Uint8Array(
      transaction.serialize({
        requireAllSignatures: true,
        verifySignatures: true,
      })
    );
  } catch (error) {
    throw new Error(
      error instanceof Error ? `The wallet returned an invalid signed transaction: ${error.message}` : 'The wallet returned an invalid signed transaction.'
    );
  }
}
