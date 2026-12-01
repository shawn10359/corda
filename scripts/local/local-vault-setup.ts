#!/usr/bin/env -S npx tsx
/* eslint-disable no-console */
/**
 * Sets the vToken oracle price on a local-mode deployment, which is the one
 * oracle-operator action no backend exposes an endpoint for.
 *
 * Standing the vault up belongs to protocol-init's keygen and initialize phases,
 * which run in the cluster the same way the deploy pipeline runs them. This
 * subcommand is invoked by scripts/local/local-update-price.sh.
 *
 * Usage: npx tsx scripts/local/local-vault-setup.ts update-price <price_raw>
 * Env:
 *   RPC_URL           default http://127.0.0.1:8899
 *   VTOKEN_ORACLE_ID  the wrapper instance id the initialize phase published
 *   KEYS_DIR          default <cwd>/.keys
 */

import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import * as anchor from '@anchor-lang/core';
import { BN } from '@anchor-lang/core';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { OracleWrapper } from '../../target/types/oracle_wrapper';

// tsx resolves JSON imports without attributes; assert-free keeps TS happy too.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const oracleWrapperIdl: any = require('../../target/idl/oracle_wrapper.json');

const RPC_URL = process.env.RPC_URL ?? 'http://127.0.0.1:8899';
const ORACLE_WRAPPER_PROGRAM_ID = new PublicKey((oracleWrapperIdl as any).address);
const PRICE_PRECISION = 1_000_000;
const KEYS_DIR = process.env.KEYS_DIR ?? path.join(process.cwd(), '.keys');

/// The oracle wrapper admin, generated in the cluster. The calling script takes it
/// out of its Secret for this run and points KEYS_DIR at where it landed; generating
/// one here instead would produce a key the deployed instance does not accept.
function loadKeypair(name: string): Keypair {
  const file = path.join(KEYS_DIR, `${name}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`${file} not found — run this via scripts/local/local-update-price.sh, which extracts it`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, 'utf-8'))));
}

async function ensureSol(connection: Connection, kp: Keypair, minSol: number) {
  const bal = await connection.getBalance(kp.publicKey);
  if (bal >= minSol * LAMPORTS_PER_SOL) return;
  const topUp = Math.ceil(minSol + 5 - bal / LAMPORTS_PER_SOL);
  for (let i = 0; i < topUp; i++) {
    try {
      const sig = await connection.requestAirdrop(kp.publicKey, LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, 'confirmed');
    } catch (_) {
      break;
    }
  }
}

// The wrapper's "vault_id" seed is a misnomer — it is the wrapper instance id,
// unrelated to any vault id, and the initialize phase picks it at random.
function deriveOraclePdas(oracleId: BN) {
  const idBytes = oracleId.toArrayLike(Buffer, 'le', 8);
  return {
    config: PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), idBytes], ORACLE_WRAPPER_PROGRAM_ID)[0],
    priceFeed: PublicKey.findProgramAddressSync([Buffer.from('price'), idBytes], ORACLE_WRAPPER_PROGRAM_ID)[0],
  };
}

async function cmdUpdatePrice(priceRaw: number) {
  const oracleIdEnv = process.env.VTOKEN_ORACLE_ID?.trim();
  if (!oracleIdEnv) {
    throw new Error('VTOKEN_ORACLE_ID env var is required (the initialize phase publishes it)');
  }

  const connection = new Connection(RPC_URL, 'confirmed');
  const admin = loadKeypair('vtoken-wrapper-admin');
  await ensureSol(connection, admin, 1);

  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(admin), { commitment: 'confirmed' });
  const oracleProgram = new anchor.Program<OracleWrapper>(oracleWrapperIdl as OracleWrapper, provider);
  const { config, priceFeed } = deriveOraclePdas(new BN(oracleIdEnv, 10));

  const sig = await oracleProgram.methods
    .updateTokenPrice(new BN(priceRaw))
    .accountsPartial({
      oracleWrapper: config,
      admin: admin.publicKey,
      priceFeed,
    })
    .signers([admin])
    .rpc();

  const priceUsd = (priceRaw / PRICE_PRECISION).toFixed(6);
  console.log(`[update-price] price set to ${priceRaw} raw ($${priceUsd}) | tx: ${sig}`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === 'update-price') {
    const priceRaw = Number(args[1]);
    if (!args[1] || isNaN(priceRaw) || priceRaw <= 0) {
      console.error('Usage: npx tsx scripts/local/local-vault-setup.ts update-price <price_raw>');
      console.error('  price_raw: integer in PRICE_PRECISION units (1_000_000 = $1.00)');
      console.error('  e.g. 1050000 → $1.05 per vToken');
      process.exit(1);
    }
    await cmdUpdatePrice(priceRaw);
    return;
  }

  console.error('Usage: npx tsx scripts/local/local-vault-setup.ts update-price <price_raw>');
  process.exit(1);
}

main().catch((err) => {
  console.error('[update-price] fatal:', err);
  process.exit(1);
});
