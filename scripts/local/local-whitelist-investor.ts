/**
 * Whitelists a wallet for the local vault's vToken, through the rbac proxy and signed
 * by the vToken whitelist signer.
 *
 * Straight on chain rather than through curator-backend: the two whitelist
 * instructions are granted to a key the backend holds and driven by its KYC webhook,
 * so there is no curator endpoint that builds one for a caller to sign. Signing with
 * that key here is what the webhook does internally, minus Sumsub — which a local
 * stack has no credentials for.
 *
 * The proxy takes `signer` and `payer` separately so that a granted authority never has
 * to hold SOL. Here they are the one key, which therefore does need some, so the script
 * tops it up from the validator faucet when it runs short.
 *
 * Requires scripts/local/local-deploy.sh to have already created the vault and granted
 * that key the add_to_vtoken_whitelist permission.
 *
 * Usage: npx tsx scripts/local/local-whitelist-investor.ts \
 *   --owner=<wallet-address-or-path-to-keypair> \
 *   --signer-keypair=<path> \
 *   --rpc-url=<url> \
 *   --vault-program-id=<pubkey> \
 *   --rbac-program-id=<pubkey> \
 *   --vault-id=<n>
 */

import * as fs from 'fs';

import * as anchor from '@anchor-lang/core';
import { BN } from '@anchor-lang/core';
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js';
import type { Connection, Keypair } from '@solana/web3.js';
import type { Rbac } from '../../target/types/rbac';
import type { Vault } from '../../target/types/vault';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const rbacIdl: any = require('../../target/idl/rbac.json');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const vaultIdl: any = require('../../target/idl/vault.json');

import { die, parseFlags, readKeypairFile, requireFlag, rpcConnection } from '../lib/common';

const VAULT_SEED = Buffer.from('vault');
const VAULT_AUTHORITY_SEED = Buffer.from('vault_authority');
const WHITELIST_ENTRY_SEED = Buffer.from('vault_whitelist_entry');
/// How long the proxied call stays valid, clamped to the authority's own ceiling.
/// Long enough to survive a slow confirmation, short enough that a signed message
/// left behind is worthless.
const PROXY_CALL_TTL_SECONDS = 300;
const MIN_SIGNER_SOL = 0.1;

const USAGE =
  'local-whitelist-investor.ts --owner=<address-or-path> --signer-keypair=<path> --rpc-url=<url> ' +
  '--vault-program-id=<pubkey> --rbac-program-id=<pubkey> --vault-id=<n>';

/// The cluster's clock, which the proxy checks `expires_at` against rather than this
/// machine's — a skewed local clock would otherwise sign something already expired.
async function chainTime(connection: Connection): Promise<number> {
  const slot = await connection.getSlot();
  const time = await connection.getBlockTime(slot);
  if (time === null) die(`the validator has no block time for slot ${slot}`);
  return time;
}

async function ensureSol(connection: Connection, signer: Keypair) {
  const lamports = await connection.getBalance(signer.publicKey);
  if (lamports >= MIN_SIGNER_SOL * LAMPORTS_PER_SOL) return;
  const signature = await connection.requestAirdrop(signer.publicKey, LAMPORTS_PER_SOL);
  await connection.confirmTransaction(signature, 'confirmed');
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const owner = requireFlag(flags, 'owner', USAGE);
  const signerKeypairPath = requireFlag(flags, 'signer-keypair', USAGE);
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const vaultProgramId = new PublicKey(requireFlag(flags, 'vault-program-id', USAGE));
  const rbacProgramId = new PublicKey(requireFlag(flags, 'rbac-program-id', USAGE));
  const vaultId = new BN(requireFlag(flags, 'vault-id', USAGE));

  // Accept either a path to a keypair file or a raw wallet address — whichever
  // it is, the caller decides; this script has no opinion on where keys live.
  const ownerAddress = new PublicKey(fs.existsSync(owner) ? readKeypairFile(owner).publicKey.toBase58() : owner);

  if (!fs.existsSync(signerKeypairPath)) die(`signer keypair not found: ${signerKeypairPath}`);
  const signer = readKeypairFile(signerKeypairPath);

  const connection = rpcConnection(rpcUrl);
  const [vaultPda] = PublicKey.findProgramAddressSync([VAULT_SEED, vaultId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);
  const [vaultAuthority] = PublicKey.findProgramAddressSync([VAULT_AUTHORITY_SEED, vaultPda.toBuffer()], rbacProgramId);

  // The whitelist signer is the fee payer as well as the granted authority, so the
  // provider wallet signs both roles with the one key.
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(signer), { commitment: 'confirmed' });
  const vaultProgram = new anchor.Program<Vault>({ ...(vaultIdl as Vault), address: vaultProgramId.toBase58() }, provider);
  const rbacProgram = new anchor.Program<Rbac>({ ...(rbacIdl as Rbac), address: rbacProgramId.toBase58() }, provider);

  const vault = await (vaultProgram.account as any).vault.fetchNullable(vaultPda);
  if (!vault) die(`vault ${vaultPda.toBase58()} does not exist — run scripts/local/local-deploy.sh first`);
  const vtokenMint: PublicKey = vault.vtokenMint;
  const [whitelistEntry] = PublicKey.findProgramAddressSync([WHITELIST_ENTRY_SEED, vtokenMint.toBuffer(), ownerAddress.toBuffer()], vaultProgramId);

  console.log(`=== whitelisting ${ownerAddress} for vault ${vaultPda} ===`);
  console.log(`signer            ${signer.publicKey}`);
  console.log(`vtokenMint        ${vtokenMint}`);
  console.log(`whitelistEntry    ${whitelistEntry}`);

  await ensureSol(connection, signer);

  const authority = await (rbacProgram.account as any).vaultAuthority.fetch(vaultAuthority);
  const expiryWindow: number = authority.expiryWindowSeconds;
  const ttl = expiryWindow === 0 ? PROXY_CALL_TTL_SECONDS : Math.min(PROXY_CALL_TTL_SECONDS, expiryWindow);
  const expiresAt = new BN((await chainTime(connection)) + ttl);

  const signature = await rbacProgram.methods
    .addToVtokenWhitelist(ownerAddress, expiresAt)
    .accountsPartial({
      vaultAuthority,
      vault: vaultPda,
      signer: signer.publicKey,
      vaultProgram: vaultProgramId,
      payer: signer.publicKey,
      vtokenMint,
      whitelistEntry,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  console.log(`=== whitelisted: tx=${signature} ===`);
}

main().catch((e) => die(`${e}`));
