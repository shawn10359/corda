#!/usr/bin/env node
/* ──────────────────────────────────────────────────────────────────────────
   vault-pubkey.mjs — print one of the Vault account's pubkey fields,
   read live from the running chain (e.g. to pass VTOKEN_MINT to the
   indexer so the per-investor USDC exposure projector is enabled).

   Usage:
     node scripts/vault-pubkey.mjs <field>

   Fields (offsets per idl/vault.json — source of truth in
   src/lib/chain/vault-reads.ts):
     compliance_authority | stablecoin_mint | vtoken_mint | stablecoin_vault | vtoken_vault

   Env (same defaults as the rest of the dev stack):
     SOLANA_RPC_URL          (default: http://127.0.0.1:8899)
     VAULT_PROGRAM_ID        (default: EMDZftq…)
     VAULT_ID                (default: 42 — the simulator's vault)
   ────────────────────────────────────────────────────────────────────────── */

import { Connection, PublicKey } from '@solana/web3.js';

const OFFSETS = {
  compliance_authority: 312,
  stablecoin_mint: 344,
  vtoken_mint: 376,
  stablecoin_vault: 408,
  vtoken_vault: 440,
};

const field = process.argv[2];
if (!field || !(field in OFFSETS)) {
  console.error(`usage: node scripts/vault-pubkey.mjs <field>\nfields: ${Object.keys(OFFSETS).join(', ')}`);
  process.exit(2);
}

const rpc = process.env.SOLANA_RPC_URL ?? 'http://127.0.0.1:8899';
const programId = new PublicKey(process.env.VAULT_PROGRAM_ID ?? 'EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa');
const vaultId = BigInt(process.env.VAULT_ID ?? '42');

const u64le = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), u64le(vaultId)], programId);

const conn = new Connection(rpc, 'confirmed');
const info = await conn.getAccountInfo(vault);
if (!info) {
  console.error(`vault not found at ${vault.toBase58()} — is the validator up?`);
  process.exit(1);
}
const off = OFFSETS[field];
process.stdout.write(new PublicKey(info.data.subarray(off, off + 32)).toBase58() + '\n');
