/*
   Vault writes: client-side signing + submission.

   Investor proposal transactions are constructed by investor-backend, which is
   also the fee and rent payer, so what arrives here already carries its
   signature. The browser keeps custody semantics clean: Privy/the connected
   wallet adds the owner signature, then the browser submits to the public RPC
   configured for the deployed UI.

   Return-value contract:
     - null: not wired here (no connected wallet/RPC, or local dev
       without investor-backend) so the demo mock path can still render.
     - throw: configured real path failed. The modal surfaces the failed
       state and retry keeps the same idempotency key/proposal PDA.
*/

import type { EntitySignature } from '@/lib/signatory';
import { ed25519 } from '@noble/curves/ed25519';
import { getAddressEncoder, getTransactionDecoder, getTransactionEncoder, isFullySignedTransaction, type Address, type SignatureBytes } from '@solana/kit';
import { Connection, PublicKey, TransactionExpiredNonceInvalidError, type TransactionConfirmationStrategy } from '@solana/web3.js';
import { getActiveSigner } from '@/lib/chain/wallet-bridge';
import { runtimeEnv } from '@/lib/runtime-env';
import { NetworkDelayError, isBlockhashExpiredError } from '@/lib/transaction-error';
import type { DepositLegalDocumentKey } from '@/lib/legal-documents';

const ATOMIC = 1_000_000;

type BuildKind = 'deposit' | 'redemption';

export interface DepositDocumentAcknowledgement {
  // Keyed off the shared document list so a new offering document cannot be
  // required in the review step without also being accepted on the wire.
  document: DepositLegalDocumentKey;
}

/**
 * Bounds a transaction with the investor's durable nonce, which keeps it landable
 * through a custodial approval policy; only the attestation inside expires it.
 */
interface DurableNonce {
  account: string;
  /** A slot as a decimal string, like every `u64` the backend sends. */
  minContextSlot: string;
}

interface BuiltInvestorTransaction {
  action: BuildKind;
  transaction: string;
  proposal: string;
  proposalId: string;
  investor: string;
  /** The protocol payer, whose signature the built transaction already carries. */
  payer: string;
  amountAtomic: string;
  /** The durable nonce's value, which stands in for the blockhash. */
  recentBlockhash: string;
  durableNonce: DurableNonce;
  estimatedVtokensAtomic?: string;
  estimatedUsdcAtomic?: string;
}

function clientRpcUrl(): string | null {
  const raw = (runtimeEnv('PUBLIC_SOLANA_RPC_URL') ?? import.meta.env.PUBLIC_SOLANA_RPC_URL ?? '').trim();
  return raw || null;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function atomicToNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / ATOMIC : null;
}

function amountToAtomic(amount: number): bigint {
  return BigInt(Math.round(amount * ATOMIC));
}

function throwErrorWithDefault(e: unknown, defaultMessage: string): never {
  if (e instanceof Error) {
    throw e;
  }
  throw new Error(defaultMessage);
}

type BuildAcceptance =
  | ({
      documentAcknowledgements?: readonly DepositDocumentAcknowledgement[];
      typedName?: string;
    } & Partial<EntitySignature>)
  | { redemptionWordingVersion?: string };

async function buildInvestorTransaction(
  kind: BuildKind,
  investor: string,
  amountAtomic: bigint,
  idempotencyKey: string | undefined,
  acceptance: BuildAcceptance
): Promise<BuiltInvestorTransaction | null> {
  if (!idempotencyKey) {
    throw new Error('Missing idempotency key for transaction build');
  }

  const signer = getActiveSigner();
  const accessToken = await signer?.getAccessToken();
  if (!accessToken) {
    throw new Error('Your session expired. Please reconnect your wallet and try again.');
  }

  const res = await fetch(`/api/transactions/${kind}/build`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      investor,
      amountAtomic: amountAtomic.toString(),
      ...acceptance,
    }),
  });

  const json = (await res.json().catch(() => null)) as
    | (Partial<Record<keyof BuiltInvestorTransaction, unknown>> & {
        error?: string;
        message?: string;
      })
    | null;

  if (!res.ok) {
    if (import.meta.env.DEV && res.status === 503 && json?.error === 'investor_backend_unavailable') {
      return null;
    }
    throw new Error(json?.message || json?.error || `Unable to build ${kind} transaction (${res.status})`);
  }

  if (!json?.transaction || !json.recentBlockhash || !json.proposalId || !isDurableNonce(json.durableNonce)) {
    throw new Error('Investor backend returned an invalid transaction build');
  }
  return json as unknown as BuiltInvestorTransaction;
}

function isDurableNonce(value: unknown): value is DurableNonce {
  if (typeof value !== 'object' || value === null) return false;
  const nonce = value as Record<string, unknown>;
  return typeof nonce.account === 'string' && typeof nonce.minContextSlot === 'string';
}

function confirmationStrategy(signature: string, prepared: BuiltInvestorTransaction): TransactionConfirmationStrategy {
  return {
    signature,
    nonceAccountPubkey: new PublicKey(prepared.durableNonce.account),
    nonceValue: prepared.recentBlockhash,
    minContextSlot: Number(prepared.durableNonce.minContextSlot),
  };
}

/**
 * Fold the wallet's signature into the transaction the backend built, so the
 * backend's signatures survive.
 *
 * Wallets answer in two shapes: the whole signed transaction, or the bare 64-byte
 * Ed25519 signature (sign-only WalletConnect wallets, Dfns among them). Either way
 * only the wallet's signature is taken, and onto `built`: a wallet that dropped
 * the payer's or nonce authority's signature would otherwise leave bytes the
 * cluster rejects for a reason the error does not name. A wallet that changed the
 * message is refused here, since its signature would not cover what the backend
 * signed, and so is a signature that doesn't verify, which the cluster would
 * otherwise reject without saying why. Legacy and v1 transactions alike; kit
 * rather than web3.js, which can't read v1.
 */
export function completeSignedTransaction(built: Uint8Array, walletResponse: Uint8Array, walletAddress: string): Uint8Array {
  const transaction = getTransactionDecoder().decode(built);
  const wallet = walletAddress as Address;
  if (!(wallet in transaction.signatures)) {
    throw new Error(`The transaction does not need a signature from ${walletAddress}`);
  }

  let signature: Uint8Array | null = walletResponse;
  if (walletResponse.length !== 64) {
    const signed = getTransactionDecoder().decode(walletResponse);
    if (!sameBytes(signed.messageBytes, transaction.messageBytes)) {
      throw new Error('The wallet changed the transaction it was asked to sign');
    }
    signature = signed.signatures[wallet] ?? null;
  }
  // An all-zero signature, a wallet's way of not signing, fails verification too.
  if (!signature || !ed25519.verify(signature, new Uint8Array(transaction.messageBytes), new Uint8Array(getAddressEncoder().encode(wallet)))) {
    throw new Error(`The wallet did not return a valid signature from ${walletAddress}`);
  }
  const completed = {
    ...transaction,
    signatures: { ...transaction.signatures, [wallet]: signature as SignatureBytes },
  };
  // Kit's own assertion throws a bare error code in production builds.
  if (!isFullySignedTransaction(completed)) {
    throw new Error('The transaction is still missing a signature');
  }
  return new Uint8Array(getTransactionEncoder().encode(completed));
}

export const NONCE_RACE_MESSAGE = 'Another transaction from this wallet went through first. Please try again.';

/**
 * A deposit and a redemption from one investor share a durable nonce, so whichever
 * lands second finds it advanced: rejected at send as "Blockhash not found", or
 * expired at confirmation. A retry rebuilds on the new nonce.
 */
export function nonceRaceError(e: unknown): Error | null {
  const lost = e instanceof TransactionExpiredNonceInvalidError || (e instanceof Error && /blockhash not found/i.test(e.message));
  return lost ? new Error(NONCE_RACE_MESSAGE) : null;
}

function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((byte, index) => byte === b[index]);
}

const RPC_LAG_RETRY_MS = 500;
// Bounds the loop if the RPC node stops advancing; 10 s is well inside the window.
const RPC_LAG_MAX_RETRIES = 20;

/**
 * Submit, resending while "Blockhash not found" is only RPC lag.
 *
 * investor-backend reads the durable nonce from its own RPC node at
 * `minContextSlot`, so the browser's node can be a few slots behind and still
 * hold the previous nonce, or no nonce account yet. That is not a lost race while
 * the browser's slot is below `minContextSlot`, so the send is retried. Once it
 * has caught up, the nonce really has moved on and the error is rethrown.
 */
export async function sendRawTransactionThroughRpcLag(
  connection: Pick<Connection, 'sendRawTransaction' | 'getSlot'>,
  signedBytes: Uint8Array,
  minContextSlot: number,
  retryDelayMs = RPC_LAG_RETRY_MS
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await connection.sendRawTransaction(signedBytes, {
        skipPreflight: false,
        maxRetries: 3,
      });
    } catch (e) {
      if (!isBlockhashExpiredError(e)) {
        throw e;
      }
      if (attempt >= RPC_LAG_MAX_RETRIES) {
        // The RPC never reached minContextSlot, so this is RPC lag, not a lost race.
        console.error('[vault-writes] RPC still lagging after retries', e);
        throw new NetworkDelayError();
      }
      let slot: number;
      try {
        slot = await connection.getSlot('confirmed');
      } catch (slotError) {
        // Whether the nonce moved on is unknown here, so the race copy does not apply.
        console.error('[vault-writes] getSlot failed after Blockhash not found', slotError);
        throw new NetworkDelayError();
      }
      if (slot >= minContextSlot) {
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

async function signSubmitAndConfirm(connection: Connection, prepared: BuiltInvestorTransaction): Promise<string> {
  const signer = getActiveSigner();
  if (!signer) throw new Error('Wallet disconnected mid-flight');

  const built = b64ToBytes(prepared.transaction);
  let signedBytes: Uint8Array;
  try {
    const response = await signer.signTransaction(built);
    signedBytes = completeSignedTransaction(built, response, signer.publicKey);
  } catch (e) {
    console.error('[vault-writes] wallet signTransaction failed', e);
    throwErrorWithDefault(e, 'Wallet signing failed');
  }

  let signature: string;
  try {
    signature = await sendRawTransactionThroughRpcLag(connection, signedBytes, Number(prepared.durableNonce.minContextSlot));
  } catch (e) {
    console.error('[vault-writes] sendRawTransaction failed', e);
    throwErrorWithDefault(nonceRaceError(e) ?? e, 'Transaction rejected by RPC');
  }

  try {
    const confirmation = await connection.confirmTransaction(confirmationStrategy(signature, prepared), 'confirmed');
    if (confirmation.value.err) {
      throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  } catch (e) {
    console.error('[vault-writes] confirmTransaction failed', signature, e);
    throwErrorWithDefault(nonceRaceError(e) ?? e, 'Transaction confirmation failed');
  }

  return signature;
}

export async function realSubmitDeposit(
  amount: number,
  idempotencyKey?: string,
  documentAcknowledgements?: readonly DepositDocumentAcknowledgement[],
  typedName?: string,
  entity?: EntitySignature
): Promise<{ txHash: string; vtokens: number } | null> {
  try {
    return await realSubmitDepositInner(amount, idempotencyKey, documentAcknowledgements, typedName, entity);
  } catch (e) {
    console.error('[realSubmitDeposit] failed', e);
    throw e;
  }
}

async function realSubmitDepositInner(
  amount: number,
  idempotencyKey?: string,
  documentAcknowledgements?: readonly DepositDocumentAcknowledgement[],
  typedName?: string,
  entity?: EntitySignature
): Promise<{ txHash: string; vtokens: number } | null> {
  const signer = getActiveSigner();
  const rpc = clientRpcUrl();
  if (!signer || !rpc) {
    console.warn('[realSubmitDeposit] falling back to mock - signer?', !!signer, 'rpc?', !!rpc);
    return null;
  }

  const amountAtomic = amountToAtomic(amount);
  const prepared = await buildInvestorTransaction('deposit', signer.publicKey, amountAtomic, idempotencyKey, {
    documentAcknowledgements,
    typedName,
    ...entity,
  });
  if (!prepared) return null;

  const connection = new Connection(rpc, 'confirmed');
  const txHash = await signSubmitAndConfirm(connection, prepared);

  return {
    txHash,
    vtokens: atomicToNumber(prepared.estimatedVtokensAtomic) ?? amount,
  };
}

export async function realSubmitRedemption(
  amount: number,
  method: 'instant' | 'standard',
  idempotencyKey?: string,
  redemptionWordingVersion?: string
): Promise<{ txHash: string; usdc: number; requestedAt: string } | null> {
  void method;
  const signer = getActiveSigner();
  const rpc = clientRpcUrl();
  if (!signer || !rpc) return null;

  const amountAtomic = amountToAtomic(amount);
  const prepared = await buildInvestorTransaction('redemption', signer.publicKey, amountAtomic, idempotencyKey, { redemptionWordingVersion });
  if (!prepared) return null;

  const connection = new Connection(rpc, 'confirmed');
  const txHash = await signSubmitAndConfirm(connection, prepared);

  return {
    txHash,
    usdc: atomicToNumber(prepared.estimatedUsdcAtomic) ?? 0,
    requestedAt: new Date().toLocaleString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: false,
    }),
  };
}
