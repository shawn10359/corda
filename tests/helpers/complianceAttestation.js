import { BN } from '@anchor-lang/core';
import { array, i64, publicKey, struct, u64, u8 } from '@anchor-lang/borsh';
import { Ed25519Program, Keypair, PublicKey } from '@solana/web3.js';

const DOMAIN_BYTES = Buffer.from('CORDA_COMPLIANCE_ATTESTATION_V1', 'ascii');

// Borsh encodes a fieldless enum as a single byte holding the variant's
// declaration-order index. The on-chain `AttestationAction` enum has
// `Investment` first (= 0), `Redemption` second (= 1), so we encode the
// `action` field as a plain u8 with these values rather than reaching for a
// full enum layout.
export const COMPLIANCE_ATTESTATION_ACTION = Object.freeze({
  INVESTMENT: 0,
  REDEMPTION: 1,
});

// `AttestationWitness { expires_at: i64, nonce: [u8; 32] }`.
const WITNESS_LAYOUT = struct([i64('expiresAt'), array(u8(), 32, 'nonce')], 'witness');

// Borsh layout for the on-chain `ComplianceAttestationMessage` struct
// defined in `packages/vault-core/src/attestation.rs`. The field order MUST
// match the Rust struct declaration; reordering or adding fields is a
// wire-format break.
const MESSAGE_LAYOUT = struct([
  array(u8(), 31, 'domain'),
  publicKey('programId'),
  publicKey('vault'),
  publicKey('investor'),
  u8('action'),
  u64('amount'),
  u64('requestId'),
  WITNESS_LAYOUT,
]);

const ensurePublicKey = (value) => {
  if (value instanceof PublicKey) return value;
  if (value?.toBuffer) return new PublicKey(value.toBuffer());
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return new PublicKey(value);
  }
  throw new Error('Invalid pubkey value');
};

const ensureNonce = (value) => {
  if (value == null) {
    return Buffer.from(Keypair.generate().publicKey.toBytes());
  }
  const nonce = Buffer.from(value);
  if (nonce.length !== 32) throw new Error('Attestation nonce must be 32 bytes');
  return nonce;
};

const toBN = (value) => {
  if (BN.isBN(value)) return value;
  if (typeof value === 'bigint') return new BN(value.toString());
  return new BN(value);
};

const normalizeAction = (action) => {
  const v = Number(action);
  if (v !== COMPLIANCE_ATTESTATION_ACTION.INVESTMENT && v !== COMPLIANCE_ATTESTATION_ACTION.REDEMPTION) {
    throw new Error(`Unknown attestation action: ${action}`);
  }
  return v;
};

export function buildComplianceAttestationMessage({ programId, vault, investor, action, amount, requestId, expiresAt, nonce }) {
  // borsh >= 1.1 reports span -1 for nested-struct layouts, so size from the
  // bytes encode() writes, not MESSAGE_LAYOUT.span.
  const scratch = Buffer.alloc(256);
  const len = MESSAGE_LAYOUT.encode(
    {
      domain: Array.from(DOMAIN_BYTES),
      programId: ensurePublicKey(programId),
      vault: ensurePublicKey(vault),
      investor: ensurePublicKey(investor),
      action: normalizeAction(action),
      amount: toBN(amount),
      requestId: toBN(requestId),
      witness: {
        expiresAt: toBN(expiresAt),
        nonce: Array.from(ensureNonce(nonce)),
      },
    },
    scratch
  );
  return Buffer.from(scratch.subarray(0, len));
}

export function createLocalComplianceAttestation({
  signerKeypair,
  programId,
  vault,
  investor,
  action,
  amount,
  requestId,
  expiresInSeconds = 300,
  nowUnixSeconds = Math.floor(Date.now() / 1000),
  nonce = /** @type {Uint8Array | Buffer | null} */ (null),
}) {
  if (!signerKeypair?.secretKey) {
    throw new Error('Attestation signer keypair is required');
  }

  const expiresAt = nowUnixSeconds + expiresInSeconds;
  const normalizedNonce = ensureNonce(nonce);
  const message = buildComplianceAttestationMessage({
    programId,
    vault,
    investor,
    action,
    amount,
    requestId,
    expiresAt,
    nonce: normalizedNonce,
  });

  const preInstruction = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: signerKeypair.secretKey,
    message,
  });

  // `attestationWitness` matches the field name on the on-chain
  // `CreateProposalParams` / `CreateRedemptionParams` ix args.
  return {
    preInstruction,
    attestationWitness: {
      expiresAt: new BN(expiresAt.toString()),
      nonce: Array.from(normalizedNonce),
    },
    message,
  };
}
