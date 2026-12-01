/* ══════════════════════════════════════════════════════════════
   WALLET BRIDGE
   ------------------------------------------------------------
   Framework-agnostic holder for the active signer. The Privy
   provider (React) registers a signer here on connect and clears
   it on disconnect; the write path (`vault-writes`, reached from
   the frozen `submitDeposit`/`submitRedemption` mock signatures)
   reads it without needing React context.

   This is the seam that lets the guarded flow hooks
   (double-submit + idempotency in useDepositFlow /
   useRedemptionFlow) stay byte-for-byte unchanged.
   ══════════════════════════════════════════════════════════════ */

export interface ActiveSigner {
  /** base58 wallet address. */
  publicKey: string;
  /** Retrieves a current Privy access token for authenticated backend calls. */
  getAccessToken: () => Promise<string | null>;
  /**
   * Sign a serialized Solana transaction. Returns whatever the wallet gives back —
   * the signed transaction, or a bare 64-byte signature — which the caller merges
   * rather than submits; see `completeSignedTransaction` in `vault-writes`.
   *
   * The caller submits to its own Connection — Privy's own
   * `signAndSendTransaction` would route to mainnet/devnet via its
   * own RPC, which can't see our localnet validator.
   */
  signTransaction: (serializedTx: Uint8Array) => Promise<Uint8Array>;
}

let active: ActiveSigner | null = null;

export function setActiveSigner(signer: ActiveSigner | null): void {
  active = signer;
}

export function getActiveSigner(): ActiveSigner | null {
  return active;
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58-encode raw bytes (e.g. a transaction signature). */
export function toBase58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      const x = digits[j] * 256 + carry;
      digits[j] = x % 58;
      carry = (x / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
  return out || '1';
}
