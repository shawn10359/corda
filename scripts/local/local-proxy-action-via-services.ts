/**
 * Runs one RBAC-proxied vault instruction through curator-backend: POSTs its `.../prepare`
 * route, signs the returned transaction with `--keypair` and submits it. A real environment
 * does this from the curator UI; the keypair stands in for the wallet connected there.
 *
 * Prints `RESULT signature=<signature>` once the transaction confirms. For an instruction routed
 * through a multisig the transaction only opens a proposal, so the line also names the
 * `multisig=` and `transactionIndex=` that approving and executing it take.
 *
 * Usage: npx tsx scripts/local/local-proxy-action-via-services.ts \
 *   --keypair=<path> \
 *   --action=<prepare route, e.g. resume or engage-emergency-stop> \
 *   [--body=<JSON object of request fields besides walletAddress>] \
 *   --curator-backend-url=<url> \
 *   --rpc-url=<url>
 */

import * as fs from 'fs';

import { Keypair, Transaction } from '@solana/web3.js';

import { die, parseFlags, readKeypairFile, requireFlag, rpcConnection } from '../lib/common';

const USAGE = 'local-proxy-action-via-services.ts --keypair=<path> --action=<route> [--body=<json>] ' + '--curator-backend-url=<url> --rpc-url=<url>';

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const keypairPath = requireFlag(flags, 'keypair', USAGE);
  const action = requireFlag(flags, 'action', USAGE);
  const curatorBackendUrl = requireFlag(flags, 'curator-backend-url', USAGE);
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const body = flags['body'] ? JSON.parse(flags['body']) : {};

  if (!fs.existsSync(keypairPath)) die(`keypair not found: ${keypairPath}`);
  const wallet: Keypair = readKeypairFile(keypairPath);
  const walletAddress = wallet.publicKey.toBase58();

  console.log(`=== ${action} via curator-backend as ${walletAddress} ===`);

  const res = await fetch(`${curatorBackendUrl}/api/curator/transactions/proxy/${action}/prepare`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-curator-address': walletAddress },
    body: JSON.stringify({ walletAddress, ...body }),
  });
  const text = await res.text();
  if (!res.ok) die(`prepare failed (${res.status}): ${text}`);
  const prepared = JSON.parse(text);

  const connection = rpcConnection(rpcUrl);
  // The backend has already signed as fee payer, and as nonce authority for a durable-nonce
  // transaction, so this adds the one signature still missing.
  const tx = Transaction.from(Buffer.from(prepared.transaction, 'base64'));
  tx.partialSign(wallet);
  const signature = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction(signature, 'confirmed');

  const proposal = prepared.squadsProposal;
  console.log(
    proposal ? `RESULT signature=${signature} multisig=${proposal.multisig} transactionIndex=${proposal.transactionIndex}` : `RESULT signature=${signature}`
  );
}

main().catch((e) => die(`${e}`));
