/**
 * Transfers half of an investor's vToken balance to a freshly generated account, using
 * SPL Token's plain (unchecked) `Transfer` instruction rather than `TransferChecked` —
 * an entirely direct on-chain transaction, no backend service involved.
 *
 * Exists to prove the indexer's vToken-mint stream — which watches token *account* state
 * rather than log mentions of the mint — captures a transfer that never references the
 * mint, the way `TransferChecked` does (see services/indexer's
 * ingest/sources/rpc/TokenAccountChangeSource.kt).
 *
 * The investor never holds SOL (the protocol payer covers every fee elsewhere in this
 * stack — see local-fund-investor.ts), so --fee-payer-keypair pays for this transaction
 * and the recipient's new ATA; the investor still signs as the source account's
 * authority, which is what plain Transfer actually checks.
 *
 * Usage: npx tsx scripts/local/local-transfer-vtoken-unchecked.ts \
 *   --investor-keypair=<path> \
 *   --fee-payer-keypair=<path> \
 *   --rpc-url=<url> \
 *   --vault-program-id=<pubkey> \
 *   --vault-id=<n>
 */

import * as fs from 'fs';

import { BN } from '@anchor-lang/core';
import * as anchor from '@anchor-lang/core';
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
} from '../../tests/helpers/token-shim';
import type { Vault } from '../../target/types/vault';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const vaultIdl: any = require('../../target/idl/vault.json');

import { die, parseFlags, readKeypairFile, readOnlyWallet, requireFlag, rpcConnection } from '../lib/common';

const VAULT_SEED = Buffer.from('vault');

const USAGE =
  'local-transfer-vtoken-unchecked.ts --investor-keypair=<path> --fee-payer-keypair=<path> ' + '--rpc-url=<url> --vault-program-id=<pubkey> --vault-id=<n>';

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const investorKeypairPath = requireFlag(flags, 'investor-keypair', USAGE);
  const feePayerKeypairPath = requireFlag(flags, 'fee-payer-keypair', USAGE);
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const vaultProgramId = new PublicKey(requireFlag(flags, 'vault-program-id', USAGE));
  const vaultId = new BN(requireFlag(flags, 'vault-id', USAGE));

  if (!fs.existsSync(investorKeypairPath)) die(`investor keypair not found: ${investorKeypairPath}`);
  const investor = readKeypairFile(investorKeypairPath);

  if (!fs.existsSync(feePayerKeypairPath)) die(`fee payer keypair not found: ${feePayerKeypairPath}`);
  const feePayer = readKeypairFile(feePayerKeypairPath);

  const connection = rpcConnection(rpcUrl);

  const [vaultPda] = PublicKey.findProgramAddressSync([VAULT_SEED, vaultId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);

  const provider = new anchor.AnchorProvider(connection, readOnlyWallet(feePayer.publicKey), { commitment: 'confirmed' });
  const program = new anchor.Program<Vault>({ ...(vaultIdl as Vault), address: vaultProgramId.toBase58() }, provider);

  console.log(`vault             ${vaultPda}`);
  const vault = await (program.account as any).vault.fetchNullable(vaultPda);
  if (!vault) die(`vault ${vaultPda.toBase58()} does not exist — run scripts/local/local-deploy.sh first`);
  const vtokenMint: PublicKey = vault.vtokenMint;
  console.log(`vtokenMint        ${vtokenMint}`);

  const investorVtokenAta = getAssociatedTokenAddressSync(vtokenMint, investor.publicKey, false, TOKEN_PROGRAM_ID);
  const balance = await connection.getTokenAccountBalance(investorVtokenAta);
  const currentAmount = BigInt(balance.value.amount);
  if (currentAmount <= 0n) {
    die(`investor ${investor.publicKey} holds no vTokens at ${investorVtokenAta} — settle a deposit first`);
  }
  const transferAmount = currentAmount / 2n;
  if (transferAmount <= 0n) die(`investor's vToken balance (${currentAmount}) is too small to halve`);

  const recipient = Keypair.generate();
  const recipientVtokenAta = getAssociatedTokenAddressSync(vtokenMint, recipient.publicKey, false, TOKEN_PROGRAM_ID);

  console.log(`investor          ${investor.publicKey}`);
  console.log(`investorVtokenAta ${investorVtokenAta} (balance ${currentAmount} raw)`);
  console.log(`recipient         ${recipient.publicKey}`);

  // Deliberately two transactions, not one. logsSubscribe(mint) "mentions" checks the whole
  // transaction's account list, not each instruction individually — bundling ATA creation
  // (which does reference the mint) into the same transaction as the transfer would make the
  // transfer transaction mention the mint too, incidentally defeating the entire point of this
  // script: proving a transaction that never references the mint at all is still captured.
  console.log("=== creating recipient's ATA (separate transaction — this one does reference the mint) ===");
  const createAtaTx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(feePayer.publicKey, recipientVtokenAta, recipient.publicKey, vtokenMint, TOKEN_PROGRAM_ID)
  );
  await sendAndConfirmTransaction(connection, createAtaTx, [feePayer]);

  console.log(`=== transferring ${transferAmount} raw vTokens via plain (unchecked) Transfer, alone in its own transaction ===`);
  const transferTx = new Transaction().add(
    createTransferInstruction(investorVtokenAta, recipientVtokenAta, investor.publicKey, transferAmount, [], TOKEN_PROGRAM_ID)
  );
  const signature = await sendAndConfirmTransaction(connection, transferTx, [feePayer, investor]);

  console.log(`=== done: signature ${signature} ===`);
  // Single machine-parseable line for the calling shell script (see
  // local-transfer-vtoken-unchecked.sh / deployment/verify-deploy.sh).
  console.log(
    `RESULT vtokenMint=${vtokenMint.toBase58()} recipient=${recipient.publicKey.toBase58()} ` +
      `transferAmountRaw=${transferAmount.toString()} investorBalanceBeforeRaw=${currentAmount.toString()} ` +
      `signature=${signature}`
  );
}

main().catch((e) => die(`${e}`));
