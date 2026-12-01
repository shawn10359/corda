#!/usr/bin/env node
/* ──────────────────────────────────────────────────────────────────────────
   whitelist.mjs — set up a wallet for real deposits on the dev stack.
     1) whitelist it on the vault   (add_to_vtoken_whitelist)
     2) airdrop SOL                  (so it can pay tx fees + rent)
     3) create its USDC ATA          (idempotent)
     4) mint test USDC to that ATA   (admin = mint authority)

   The vault rejects deposits from an owner without a whitelist_entry,
   and a deposit needs USDC + SOL — so the connected Privy wallet
   needs all three on a fresh dev stack. Run this once per wallet.

   Usage:
     node scripts/whitelist.mjs <owner-pubkey>

   Env:
     CORDA_PROTOCOL_DIR     (default: ../corda-protocol-mvp)
     SOLANA_RPC_URL         (default: http://127.0.0.1:8899)
     VAULT_PROGRAM_ID       (default: EMDZftq…)
     VAULT_ID               (default: 42 — the simulator's vault)
     FUND_USDC              UI USDC to mint            (default: 10000)
     FUND_SOL               SOL to airdrop             (default: 2)

   Signs with the admin keypair (corda-protocol-mvp/.keys/payer.json) —
   the simulator's admin, the vault's compliance_authority, and the
   USDC mint authority. Idempotent: re-running tops up funds and is
   a no-op on the whitelist if already set.
   ────────────────────────────────────────────────────────────────────────── */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* Load .env.local from the repo root so the script picks up the
   freshly-wired PUBLIC_VAULT_PROGRAM_ID after every local bring-up.
   Node CLI scripts don't read dotenv files automatically
   the way Vite does, and the old hardcoded fallback further down
   silently masks the drift when target/ is wiped and the keypair
   regenerates. Don't overwrite values already in the env so a
   caller's explicit setting still wins. */
(() => {
  const __here = path.dirname(fileURLToPath(import.meta.url));
  const envFile = path.resolve(__here, '..', '.env.local');
  try {
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* missing .env.local is fine */
  }
})();

import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from './token-shim.mjs';

const ADD_TO_WHITELIST_DISC = 5; // idl/vault.json `add_to_vtoken_whitelist`
const STABLECOIN_MINT_OFFSET = 344; // Vault account offsets (idl/vault.json)
const VTOKEN_MINT_OFFSET = 376;
const USDC_DECIMALS = 6; // matches the simulator's createMint
const SEED_VAULT = Buffer.from('vault');
const SEED_WHITELIST_ENTRY = Buffer.from('vault_whitelist_entry');

const here = path.dirname(fileURLToPath(import.meta.url));
const rrDir = path.resolve(here, '..');
const protoDir = process.env.CORDA_PROTOCOL_DIR ?? path.resolve(rrDir, '..', 'corda-protocol-mvp');
const rpcUrl = process.env.SOLANA_RPC_URL ?? 'http://127.0.0.1:8899';
const programId = new PublicKey(process.env.VAULT_PROGRAM_ID ?? 'EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa');
const vaultId = BigInt(process.env.VAULT_ID ?? '42');
const fundUsdc = Number(process.env.FUND_USDC ?? '10000');
const fundSol = Number(process.env.FUND_SOL ?? '2');

const arg = process.argv[2];
if (!arg) {
  console.error('usage: node scripts/whitelist.mjs <owner-pubkey>');
  process.exit(2);
}
const owner = new PublicKey(arg);

const u64le = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const loadKeypair = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));

async function ensureSol(conn, target, minLamports, requestLamports) {
  const bal = await conn.getBalance(target);
  if (bal >= minLamports) {
    console.log(`  SOL balance ${(bal / LAMPORTS_PER_SOL).toFixed(3)} — sufficient.`);
    return;
  }
  console.log(`  Airdropping ${requestLamports / LAMPORTS_PER_SOL} SOL to ${target.toBase58()}…`);
  const sig = await conn.requestAirdrop(target, requestLamports);
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  const after = await conn.getBalance(target);
  console.log(`  SOL now: ${(after / LAMPORTS_PER_SOL).toFixed(3)}`);
}

async function main() {
  const admin = loadKeypair(path.join(protoDir, '.keys', 'payer.json'));
  console.log(`admin (authority+payer+mint authority): ${admin.publicKey.toBase58()}`);

  const [vault] = PublicKey.findProgramAddressSync([SEED_VAULT, u64le(vaultId)], programId);
  console.log(`vault PDA (id=${vaultId}): ${vault.toBase58()}`);

  const conn = new Connection(rpcUrl, 'confirmed');
  const vaultInfo = await conn.getAccountInfo(vault);
  if (!vaultInfo) throw new Error(`vault not found at ${vault.toBase58()} — is the stack up?`);
  const stablecoinMint = new PublicKey(vaultInfo.data.subarray(STABLECOIN_MINT_OFFSET, STABLECOIN_MINT_OFFSET + 32));
  const vtokenMint = new PublicKey(vaultInfo.data.subarray(VTOKEN_MINT_OFFSET, VTOKEN_MINT_OFFSET + 32));
  console.log(`stablecoin_mint:   ${stablecoinMint.toBase58()}`);
  console.log(`vtoken_mint: ${vtokenMint.toBase58()}`);

  const [whitelistEntry] = PublicKey.findProgramAddressSync([SEED_WHITELIST_ENTRY, vtokenMint.toBuffer(), owner.toBuffer()], programId);
  const investorStablecoin = getAssociatedTokenAddressSync(stablecoinMint, owner, false, TOKEN_PROGRAM_ID);
  console.log(`investor USDC ATA: ${investorStablecoin.toBase58()}`);

  // 1) SOL airdrop (separate RPC call — can't bundle with other ixs)
  console.log('\n[1/3] Funding SOL…');
  await ensureSol(conn, owner, Math.floor(fundSol * 0.5 * LAMPORTS_PER_SOL), Math.floor(fundSol * LAMPORTS_PER_SOL));

  // 2 + 3) Whitelist + ATA-create + mintTo, in one tx
  const ixs = [];

  const existingWhitelist = await conn.getAccountInfo(whitelistEntry);
  if (existingWhitelist) {
    console.log('\n[2/3] Whitelist already exists — skipping.');
  } else {
    console.log('\n[2/3] Adding to vToken whitelist…');
    ixs.push(
      new TransactionInstruction({
        programId,
        data: Buffer.concat([Buffer.from([ADD_TO_WHITELIST_DISC]), owner.toBuffer()]),
        keys: [
          { pubkey: vault, isSigner: false, isWritable: false },
          { pubkey: admin.publicKey, isSigner: true, isWritable: false }, // authority
          { pubkey: admin.publicKey, isSigner: true, isWritable: true }, // payer
          { pubkey: vtokenMint, isSigner: false, isWritable: false },
          { pubkey: whitelistEntry, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
      })
    );
  }

  console.log(`[3/3] Topping up ${fundUsdc} USDC to investor ATA…`);
  ixs.push(createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, investorStablecoin, owner, stablecoinMint, TOKEN_PROGRAM_ID));
  const atomicAmount = BigInt(Math.round(fundUsdc * 10 ** USDC_DECIMALS));
  ixs.push(createMintToInstruction(stablecoinMint, investorStablecoin, admin.publicKey, atomicAmount, [], TOKEN_PROGRAM_ID));

  const tx = new Transaction().add(...ixs);
  tx.feePayer = admin.publicKey;
  const sig = await sendAndConfirmTransaction(conn, tx, [admin]);
  console.log(`\n✓ owner ${owner.toBase58()} is ready.`);
  console.log(`  whitelist entry: ${whitelistEntry.toBase58()}`);
  console.log(`  USDC ATA:        ${investorStablecoin.toBase58()}  (+${fundUsdc} USDC)`);
  console.log(`  tx:              ${sig}`);
}

main().catch((e) => {
  console.error('\nsetup failed:', e.message ?? e);
  if (e.logs) console.error(e.logs.join('\n'));
  process.exit(1);
});
