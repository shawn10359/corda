import { describe, expect, it } from 'vitest';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { completeSignedTransaction, singleTransactionForApproval, transactionNonceAccount } from '../src/chain/walletSignature';
import type { PreparedCuratorTransaction } from '../src/chain/transactionClient';

function signingRequest() {
  const signer = Keypair.generate();
  const transaction = new Transaction({
    feePayer: signer.publicKey,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
  }).add(
    SystemProgram.transfer({
      fromPubkey: signer.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    })
  );
  const original = transaction.serialize({ requireAllSignatures: false });
  transaction.sign(signer);
  return { signer, transaction, original };
}

describe('curator wallet signature responses', () => {
  it.each([undefined, new Uint8Array()])('rejects an empty SDK response before submission', (response) => {
    const { signer, original } = signingRequest();
    expect(() => completeSignedTransaction(original, response, signer.publicKey.toBase58())).toThrow(
      'The wallet returned no signature. Check pending approvals before trying again.'
    );
  });

  it('reattaches the DFNS signature-only response to the original transaction', () => {
    const { signer, transaction, original } = signingRequest();
    const completed = completeSignedTransaction(original, transaction.signature!, signer.publicKey.toBase58());
    expect(Buffer.from(completed)).toEqual(transaction.serialize());
    expect(Transaction.from(completed).verifySignatures()).toBe(true);
  });

  it('accepts a complete signed transaction from a standard Solana wallet', () => {
    const { signer, transaction, original } = signingRequest();
    const completed = completeSignedTransaction(original, transaction.serialize(), signer.publicKey.toBase58());
    expect(Buffer.from(completed)).toEqual(transaction.serialize());
  });

  it.each(['instruction', 'nonce'])('rejects a valid signature for another request with a different %s', (changed) => {
    const { signer, original } = signingRequest();
    const other = Transaction.from(original);
    if (changed === 'nonce') other.recentBlockhash = Keypair.generate().publicKey.toBase58();
    else
      other.instructions[0] = SystemProgram.transfer({
        fromPubkey: signer.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 2,
      });
    other.sign(signer);
    expect(other.verifySignatures()).toBe(true);
    expect(() => completeSignedTransaction(original, other.serialize(), signer.publicKey.toBase58())).toThrow('different transaction than requested');
  });

  it('rejects a response missing the requested wallet signature', () => {
    const { signer, original } = signingRequest();
    expect(() => completeSignedTransaction(original, original, signer.publicKey.toBase58())).toThrow('did not include a signature');
  });

  it('rejects an invalid signature before the transaction can be submitted', () => {
    const { signer, original } = signingRequest();
    expect(() => completeSignedTransaction(original, new Uint8Array(64).fill(1), signer.publicKey.toBase58())).toThrow('invalid signed transaction');
  });
});

describe('one wallet request per curator action', () => {
  const action: PreparedCuratorTransaction = {
    action: 'execute-proxy',
    label: 'Off-ramp',
    description: 'Transfer selected subscriptions',
    transaction: new Uint8Array([1]),
    priceSensitive: false,
    expiresAt: null,
  };

  it('uses the single backend transaction, including several instructions atomically', () => {
    expect(singleTransactionForApproval(action).transaction).toBe(action.transaction);
    expect(singleTransactionForApproval({ ...action, steps: [] }).transaction).toBe(action.transaction);
  });

  it('supports an explicit single step', () => {
    const step = { label: 'Mint', description: '', transaction: new Uint8Array([2]) };
    expect(singleTransactionForApproval({ ...action, steps: [step] })).toBe(step);
  });

  it('refuses to automatically request the next approval in a multi-transaction response', () => {
    const step = singleTransactionForApproval(action);
    expect(() => singleTransactionForApproval({ ...action, steps: [step, step] })).toThrow('No wallet approval was requested');
  });
});

describe('custody nonce identification', () => {
  it('identifies a nonce advance without mistaking it for a SOL transfer', () => {
    const { transaction } = signingRequest();
    const noncePubkey = Keypair.generate().publicKey;
    transaction.instructions.unshift(SystemProgram.nonceAdvance({ noncePubkey, authorizedPubkey: transaction.feePayer! }));
    const bytes = transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
    expect(transactionNonceAccount(bytes)).toBe(noncePubkey.toBase58());
  });

  it('leaves ordinary recent-blockhash transactions independent', () => {
    expect(transactionNonceAccount(signingRequest().original)).toBeNull();
  });
});
