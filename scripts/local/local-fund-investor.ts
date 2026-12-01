/**
 * Funds an investor wallet with the stablecoin it deposits, against an
 * already-created local vault — exercising the deployed stack, not deploying it
 * (see deployment/deploy-protocol.sh, which stands the vault up and deliberately
 * doesn't touch any investor).
 *
 * Deliberately no SOL: the protocol payer covers the fee and the proposal PDA's
 * rent, and the mint authority funds the ATA below, so an investor that never holds
 * SOL is the case worth testing.
 *
 * Reads the vault's stablecoinMint from its already-initialized on-chain account
 * (dies if the vault doesn't exist yet — run scripts/local/local-deploy.sh first)
 * and mints directly from there — --mint-authority-keypair must be the exact
 * keypair the deploy gave the throwaway stablecoin mint (the fixed local convention
 * is .keys/deploy-authority.json).
 *
 * Takes everything as explicit flags — no env vars, no defaults — so it has
 * no opinion on where keys live or which investor/amount is in play; that's
 * the caller's job (see scripts/local/local-fund-investor.sh).
 *
 * Usage: npx tsx scripts/local/local-fund-investor.ts \
 *   --investor-keypair=<path> \
 *   --stablecoin-amount=<n> \
 *   --mint-authority-keypair=<path> \
 *   --rpc-url=<url> \
 *   --vault-program-id=<pubkey> \
 *   --vault-id=<n>
 */

import * as fs from 'fs';

import { BN } from '@anchor-lang/core';
import * as anchor from '@anchor-lang/core';
import { PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, mintTo } from '../../tests/helpers/token-shim';
import type { Vault } from '../../target/types/vault';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const vaultIdl: any = require('../../target/idl/vault.json');

import { die, parseFlags, readKeypairFile, readOnlyWallet, requireFlag, rpcConnection } from '../lib/common';

const STABLECOIN_DECIMALS = 6;
const VAULT_SEED = Buffer.from('vault');

const USAGE =
  'local-fund-investor.ts --investor-keypair=<path> --stablecoin-amount=<n> --mint-authority-keypair=<path> ' +
  '--rpc-url=<url> --vault-program-id=<pubkey> --vault-id=<n>';

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const investorKeypairPath = requireFlag(flags, 'investor-keypair', USAGE);
  const stablecoinAmount = requireFlag(flags, 'stablecoin-amount', USAGE);
  const mintAuthorityKeypairPath = requireFlag(flags, 'mint-authority-keypair', USAGE);
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const vaultProgramId = new PublicKey(requireFlag(flags, 'vault-program-id', USAGE));
  const vaultId = new BN(requireFlag(flags, 'vault-id', USAGE));

  if (!fs.existsSync(investorKeypairPath)) die(`investor keypair not found: ${investorKeypairPath}`);
  const investor = readKeypairFile(investorKeypairPath);

  if (!fs.existsSync(mintAuthorityKeypairPath)) die(`mint authority keypair not found: ${mintAuthorityKeypairPath}`);
  const mintAuthority = readKeypairFile(mintAuthorityKeypairPath);

  const connection = rpcConnection(rpcUrl);

  const [vaultPda] = PublicKey.findProgramAddressSync([VAULT_SEED, vaultId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);

  const provider = new anchor.AnchorProvider(connection, readOnlyWallet(mintAuthority.publicKey), { commitment: 'confirmed' });
  const program = new anchor.Program<Vault>({ ...(vaultIdl as Vault), address: vaultProgramId.toBase58() }, provider);

  console.log(`vault             ${vaultPda}`);
  const vault = await (program.account as any).vault.fetchNullable(vaultPda);
  if (!vault) die(`vault ${vaultPda.toBase58()} does not exist — run scripts/local/local-deploy.sh first`);
  const stablecoinMint: PublicKey = vault.stablecoinMint;

  console.log(`investor          ${investor.publicKey}`);
  console.log(`stablecoinMint          ${stablecoinMint}`);

  // A non-zero balance means an earlier run funded this wallet, so a deposit
  // succeeding no longer proves the payer is wired up.
  const lamports = await connection.getBalance(investor.publicKey);
  console.log(`investor SOL      ${lamports} lamports (expected 0 — the protocol payer pays)`);

  console.log(`=== minting ${stablecoinAmount} stablecoin to investor ===`);
  const investorStablecoinAta = getAssociatedTokenAddressSync(stablecoinMint, investor.publicKey, false, TOKEN_PROGRAM_ID);
  const createAtaTx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(mintAuthority.publicKey, investorStablecoinAta, investor.publicKey, stablecoinMint, TOKEN_PROGRAM_ID)
  );
  await sendAndConfirmTransaction(connection, createAtaTx, [mintAuthority]);
  await mintTo(
    connection,
    mintAuthority,
    stablecoinMint,
    investorStablecoinAta,
    mintAuthority,
    Math.round(Number(stablecoinAmount) * 10 ** STABLECOIN_DECIMALS),
    [],
    undefined,
    TOKEN_PROGRAM_ID
  );

  console.log(`=== done: investor ${investor.publicKey} holds ${stablecoinAmount} stablecoin at ${investorStablecoinAta} ===`);
}

main().catch((e) => die(`${e}`));
