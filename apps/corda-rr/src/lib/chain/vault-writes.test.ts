// @vitest-environment node
//
// web3.js's buffer-layout rejects a Buffer from a different `Uint8Array` realm than
// its own, which is what the suite-wide jsdom environment produces.
import { describe, it, expect, vi } from 'vitest';
import {
  AccountRole,
  appendTransactionMessageInstruction,
  compileTransaction,
  createTransactionMessage,
  generateKeyPair,
  getAddressFromPublicKey,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingDurableNonce,
  type Nonce,
} from '@solana/kit';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionExpiredNonceInvalidError,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';
import { completeSignedTransaction, NONCE_RACE_MESSAGE, nonceRaceError, sendRawTransactionThroughRpcLag } from '@/lib/chain/vault-writes';
import { NetworkDelayError } from '@/lib/transaction-error';

// What investor-backend returns: the payer pays and has signed; the investor's
// signature is outstanding.
function builtByBackend(payer: Keypair, investor: PublicKey) {
  const transaction = new Transaction({
    feePayer: payer.publicKey,
    blockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(),
    lastValidBlockHeight: 1_000,
  }).add(
    new TransactionInstruction({
      programId: SystemProgram.programId,
      keys: [{ pubkey: investor, isSigner: true, isWritable: true }],
      data: Buffer.from([1]),
    })
  );
  transaction.partialSign(payer);
  return transaction;
}

function serialized(transaction: Transaction) {
  return new Uint8Array(transaction.serialize({ requireAllSignatures: false, verifySignatures: false }));
}

function signatureOf(bytes: Uint8Array, key: PublicKey) {
  return Transaction.from(bytes).signatures.find(({ publicKey }) => publicKey.equals(key))?.signature;
}

describe('completeSignedTransaction', () => {
  it('keeps the payer signature when the wallet returns the whole transaction', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    const walletCopy = Transaction.from(serialized(built));
    walletCopy.partialSign(investor);

    const out = completeSignedTransaction(serialized(built), serialized(walletCopy), investor.publicKey.toBase58());

    expect(signatureOf(out, payer.publicKey)).not.toBeNull();
    expect(signatureOf(out, investor.publicKey)).not.toBeNull();
  });

  it('reattaches a bare 64-byte signature to the transaction the backend built', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    const walletCopy = Transaction.from(serialized(built));
    walletCopy.partialSign(investor);
    const bare = signatureOf(serialized(walletCopy), investor.publicKey)!;
    expect(bare.length).toBe(64);

    const out = completeSignedTransaction(serialized(built), new Uint8Array(bare), investor.publicKey.toBase58());

    expect(signatureOf(out, payer.publicKey)).not.toBeNull();
    expect(signatureOf(out, investor.publicKey)).not.toBeNull();
  });

  // A wallet that rebuilt the transaction would otherwise reach the cluster as an
  // opaque rejection.
  it('restores the payer signature a wallet response dropped', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    const rebuilt = Transaction.from(serialized(built));
    rebuilt.signatures = rebuilt.signatures.map((entry) => (entry.publicKey.equals(payer.publicKey) ? { publicKey: entry.publicKey, signature: null } : entry));
    rebuilt.partialSign(investor);

    const out = completeSignedTransaction(serialized(built), serialized(rebuilt), investor.publicKey.toBase58());

    expect(signatureOf(out, payer.publicKey)).toEqual(signatureOf(serialized(built), payer.publicKey));
    expect(Transaction.from(out).verifySignatures()).toBe(true);
  });

  it('throws when the wallet signed a different message', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    const changed = Transaction.from(serialized(built));
    changed.recentBlockhash = new PublicKey(new Uint8Array(32).fill(4)).toBase58();
    changed.signatures = changed.signatures.map(({ publicKey }) => ({
      publicKey,
      signature: null,
    }));
    changed.partialSign(investor);

    expect(() => completeSignedTransaction(serialized(built), serialized(changed), investor.publicKey.toBase58())).toThrow('changed the transaction');
  });

  it('throws naming the wallet when its response carries no signature from it', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    expect(() => completeSignedTransaction(serialized(built), serialized(built), investor.publicKey.toBase58())).toThrow(investor.publicKey.toBase58());
  });

  // The cluster would otherwise reject it without saying which signature was wrong.
  it.each([
    ["one that doesn't verify", new Uint8Array(64).fill(7)],
    ['an all-zero one', new Uint8Array(64)],
  ])('refuses a bare signature that is %s', (_, bare) => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const built = builtByBackend(payer, investor.publicKey);

    expect(() => completeSignedTransaction(serialized(built), bare, investor.publicKey.toBase58())).toThrow(
      `valid signature from ${investor.publicKey.toBase58()}`
    );
  });

  it('refuses to complete a transaction the backend did not sign', () => {
    const payer = Keypair.generate();
    const investor = Keypair.generate();
    const unsigned = Transaction.from(serialized(builtByBackend(payer, investor.publicKey)));
    unsigned.signatures = unsigned.signatures.map(({ publicKey }) => ({
      publicKey,
      signature: null,
    }));
    const walletCopy = Transaction.from(serialized(unsigned));
    walletCopy.partialSign(investor);
    const bare = signatureOf(serialized(walletCopy), investor.publicKey)!;

    expect(() => completeSignedTransaction(serialized(unsigned), new Uint8Array(bare), investor.publicKey.toBase58())).toThrow('still missing a signature');
  });

  describe('durable-nonce v1 transactions', () => {
    async function keyPair() {
      const pair = await generateKeyPair();
      return { pair, address: await getAddressFromPublicKey(pair.publicKey) };
    }

    // What investor-backend returns with a durable nonce: payer and nonce authority
    // have signed, the investor is outstanding.
    async function builtV1(signer?: Awaited<ReturnType<typeof keyPair>>) {
      const [payer, authority, newInvestor, nonceAccount, nonce, program] = await Promise.all(Array.from({ length: 6 }, keyPair));
      const investor = signer ?? newInvestor;
      const message = pipe(
        // Kit 6.9 builds v1 but doesn't type it yet.
        createTransactionMessage({ version: 1 as unknown as 0 }),
        (m) => setTransactionMessageFeePayer(payer.address, m),
        (m) =>
          setTransactionMessageLifetimeUsingDurableNonce(
            {
              nonce: nonce.address as string as Nonce,
              nonceAccountAddress: nonceAccount.address,
              nonceAuthorityAddress: authority.address,
            },
            m
          ),
        (m) =>
          appendTransactionMessageInstruction(
            {
              programAddress: program.address,
              accounts: [{ address: investor.address, role: AccountRole.WRITABLE_SIGNER }],
              data: new Uint8Array([1]),
            },
            m
          )
      );
      const transaction = await partiallySignTransaction([payer.pair, authority.pair], compileTransaction(message));
      const bytes = new Uint8Array(getTransactionEncoder().encode(transaction));
      return { payer, authority, investor, bytes };
    }

    function signaturesOf(bytes: Uint8Array) {
      return getTransactionDecoder().decode(bytes).signatures;
    }

    async function signedByWallet(bytes: Uint8Array, pair: CryptoKeyPair) {
      const transaction = getTransactionDecoder().decode(bytes);
      // A copy: kit 6.9's signBytes signs a view's whole buffer when the view starts at
      // byte 0, which a decoded v1 message does, so it would sign the signatures too.
      const signed = await partiallySignTransaction([pair], {
        ...transaction,
        messageBytes: transaction.messageBytes.slice() as unknown as typeof transaction.messageBytes,
      });
      return new Uint8Array(getTransactionEncoder().encode(signed));
    }

    it('completes from a whole signed transaction', async () => {
      const { payer, authority, investor, bytes } = await builtV1();
      expect(bytes[0]).toBe(0x81); // v1 puts the message, and its version, first.
      expect(() => VersionedTransaction.deserialize(bytes)).toThrow();

      const out = completeSignedTransaction(bytes, await signedByWallet(bytes, investor.pair), investor.address);

      const signatures = signaturesOf(out);
      for (const key of [payer, authority, investor]) {
        expect(signatures[key.address]).not.toBeNull();
      }
      expect(signatures[payer.address]).toEqual(signaturesOf(bytes)[payer.address]);
    });

    it('completes from a bare 64-byte signature', async () => {
      const { authority, investor, bytes } = await builtV1();
      const bare = signaturesOf(await signedByWallet(bytes, investor.pair))[investor.address]!;

      const out = completeSignedTransaction(bytes, bare, investor.address);

      expect(signaturesOf(out)[investor.address]).toEqual(bare);
      expect(signaturesOf(out)[authority.address]).toEqual(signaturesOf(bytes)[authority.address]);
    });

    it('throws when the wallet signed a different message', async () => {
      const { investor, bytes } = await builtV1();
      const other = await builtV1(investor);

      await expect(async () => completeSignedTransaction(bytes, await signedByWallet(other.bytes, investor.pair), investor.address)).rejects.toThrow(
        'changed the transaction'
      );
    });
  });
});

describe('sendRawTransactionThroughRpcLag', () => {
  const MIN_CONTEXT_SLOT = 1_000;
  const bytes = new Uint8Array([1]);

  function blockhashNotFound() {
    return Object.assign(new Error('Simulation failed. Message: Transaction simulation failed: Blockhash not found.'), {
      transactionMessage: 'Transaction simulation failed: Blockhash not found',
      transactionLogs: [],
    });
  }

  function connection(slot: number) {
    return {
      sendRawTransaction: vi.fn(),
      getSlot: vi.fn().mockResolvedValue(slot),
    };
  }

  it("resends while the RPC's slot is below minContextSlot", async () => {
    const rpc = connection(MIN_CONTEXT_SLOT - 5);
    rpc.sendRawTransaction.mockRejectedValueOnce(blockhashNotFound()).mockResolvedValueOnce('sig');

    await expect(sendRawTransactionThroughRpcLag(rpc, bytes, MIN_CONTEXT_SLOT, 0)).resolves.toBe('sig');
    expect(rpc.sendRawTransaction).toHaveBeenCalledTimes(2);
  });

  it('rethrows once the RPC has reached minContextSlot, since the nonce moved on', async () => {
    const rpc = connection(MIN_CONTEXT_SLOT);
    const advanced = blockhashNotFound();
    rpc.sendRawTransaction.mockRejectedValue(advanced);

    await expect(sendRawTransactionThroughRpcLag(rpc, bytes, MIN_CONTEXT_SLOT, 0)).rejects.toBe(advanced);
    expect(rpc.sendRawTransaction).toHaveBeenCalledTimes(1);
  });

  it('throws a network error, not a lost race, when the slot lookup fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rpc = connection(0);
    const rpcDown = new Error('rpc down');
    rpc.getSlot.mockRejectedValue(rpcDown);
    rpc.sendRawTransaction.mockRejectedValue(blockhashNotFound());

    await expect(sendRawTransactionThroughRpcLag(rpc, bytes, MIN_CONTEXT_SLOT, 0)).rejects.toBeInstanceOf(NetworkDelayError);
    expect(rpc.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('getSlot failed'), rpcDown);
    consoleError.mockRestore();
  });

  it('stops resending with a network error, not a lost race, if the RPC never catches up', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rpc = connection(MIN_CONTEXT_SLOT - 1);
    rpc.sendRawTransaction.mockRejectedValue(blockhashNotFound());

    await expect(sendRawTransactionThroughRpcLag(rpc, bytes, MIN_CONTEXT_SLOT, 0)).rejects.toBeInstanceOf(NetworkDelayError);
    expect(rpc.sendRawTransaction).toHaveBeenCalledTimes(21);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('RPC still lagging'), expect.any(Error));
    consoleError.mockRestore();
  });

  it('does not retry other send errors', async () => {
    const rpc = connection(0);
    rpc.sendRawTransaction.mockRejectedValue(new Error('insufficient funds'));

    await expect(sendRawTransactionThroughRpcLag(rpc, bytes, MIN_CONTEXT_SLOT, 0)).rejects.toThrow('insufficient funds');
    expect(rpc.getSlot).not.toHaveBeenCalled();
  });
});

describe('nonceRaceError', () => {
  const rejected = new Error('Simulation failed. \nMessage: Transaction simulation failed: Blockhash not found.');

  it('explains a nonce another transaction advanced, at send or at confirmation', () => {
    expect(nonceRaceError(rejected)?.message).toBe(NONCE_RACE_MESSAGE);
    expect(nonceRaceError(new TransactionExpiredNonceInvalidError('sig'))?.message).toBe(NONCE_RACE_MESSAGE);
  });

  it('leaves other failures alone', () => {
    expect(nonceRaceError(new Error('insufficient funds'))).toBeNull();
  });
});
