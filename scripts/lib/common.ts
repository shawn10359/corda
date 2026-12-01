/**
 * Shared helpers for the devnet operator scripts in scripts/. Factored out of
 * the per-script copies so there's a single source of truth.
 */

import { readFileSync } from 'fs';

import { AnchorProvider, Idl, Program, Wallet } from '@anchor-lang/core';
import { Commitment, Connection, Keypair, PublicKey } from '@solana/web3.js';

/** Default commitment; pinning it keeps blockhash and preflight in sync. */
const DEFAULT_COMMITMENT = 'confirmed' as Commitment;

export function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** Parses `--flag=value` CLI args (process.argv.slice(2)) into a plain object. */
export function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const match = /^--([a-z0-9-]+)=(.*)$/.exec(arg);
    if (match) flags[match[1]] = match[2];
  }
  return flags;
}

/** Returns flags[name], or dies with a usage message if it's missing/empty. */
export function requireFlag(flags: Record<string, string>, name: string, usage: string): string {
  const v = flags[name];
  if (v === undefined || v === '') die(`missing required --${name}\nusage: ${usage}`);
  return v;
}

/** Read a solana-keygen keypair file. */
export function readKeypairFile(file: string): Keypair {
  try {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, 'utf8'))));
  } catch (e) {
    return die(`read ${file}: ${e}`);
  }
}

/** Build a Program whose id is the keypair-derived pubkey, not the IDL address. */
export function programWithId<I extends Idl>(idl: unknown, id: PublicKey, provider: AnchorProvider): Program<I> {
  return new Program<I>({ ...(idl as I), address: id.toBase58() }, provider);
}

/** RPC connection at [DEFAULT_COMMITMENT] with a bounded confirmation timeout. */
export function rpcConnection(rpcUrl: string): Connection {
  return new Connection(rpcUrl, { commitment: DEFAULT_COMMITMENT, confirmTransactionInitialTimeout: 60_000 });
}

/**
 * Read-only Anchor wallet: satisfies the provider interface but signs nothing.
 * For scripts that only read chain state (or sign every tx explicitly elsewhere).
 * Typed as the payer-less subset of Wallet (it genuinely has no `payer`), which
 * AnchorProvider still accepts — so `.payer` can't be read as a defined Keypair.
 */
export function readOnlyWallet(publicKey: PublicKey): Pick<Wallet, 'publicKey' | 'signTransaction' | 'signAllTransactions'> {
  return {
    publicKey,
    signTransaction: async (tx: any) => tx,
    signAllTransactions: async (txs: any[]) => txs,
  };
}

/** convert a hexstring to a byte sequence */
export function hexStringToBytes(hexString: string) {
  if (hexString.length % 2 !== 0) {
    throw 'Must have an even number of hex digits to convert to bytes';
  }
  let c = hexString.startsWith('0x') ? 2 : 0;
  let bytes = [];
  for (; c < hexString.length; c += 2) {
    bytes.push(parseInt(hexString.substring(c, c + 2), 16));
  }
  return bytes;
}
