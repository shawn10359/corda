/**
 * Deposits stablecoin into the local vault; this script plays the
 * browser's role of signing it with the investor's own key and submitting it.
 *
 * At the end, looks the resulting proposal back up via indexer-query's GET
 * /api/curator/proposals?investor=...&proposalType=deposit and prints it —
 * expect status=PENDING here; run local-settlement.sh afterwards to see it
 * flip to SETTLED.
 *
 * Usage: npx tsx scripts/local/local-deposit-investor-via-services.ts \
 *   --investor-keypair=<path> \
 *   --amount-stablecoin=<n> \
 *   --investor-backend-url=<url> \
 *   --indexer-query-url=<url> \
 *   --rpc-url=<url> \
 *   [--privy-access-token=<jwt>]
 */

import * as fs from 'fs';
import { randomUUID } from 'crypto';

import { BN } from '@anchor-lang/core';
import { createKeyPairFromBytes, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction } from '@solana/kit';
import { Keypair, PublicKey } from '@solana/web3.js';

import { die, parseFlags, readKeypairFile, requireFlag, rpcConnection } from '../lib/common';

const STABLECOIN_DECIMALS = 6;

// Kept in lockstep with the offering documents the investor-backend requires on a
// deposit (`validate_deposit_documents` in apps/investor-backend/src/routes/transactions.rs).
const DEPOSIT_DOCUMENTS = ['offering-memorandum', 'pricing-supplement', 'subscription-agreement', 'tokenized-loan-note'] as const;

const USAGE =
  'local-deposit-investor-via-services.ts --investor-keypair=<path> --amount-stablecoin=<n> ' +
  '--investor-backend-url=<url> --indexer-query-url=<url> --rpc-url=<url> [--privy-access-token=<jwt>]';

async function postJson(url: string, body: unknown, extraHeaders: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) die(`POST ${url} failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok) die(`GET ${url} failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const investorKeypairPath = requireFlag(flags, 'investor-keypair', USAGE);
  const amountStablecoin = requireFlag(flags, 'amount-stablecoin', USAGE);
  const investorBackendUrl = requireFlag(flags, 'investor-backend-url', USAGE);
  const indexerQueryUrl = requireFlag(flags, 'indexer-query-url', USAGE);
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const privyAccessToken = flags['privy-access-token'];

  if (!fs.existsSync(investorKeypairPath)) die(`investor keypair not found: ${investorKeypairPath}`);
  const investorKeypair: Keypair = readKeypairFile(investorKeypairPath);

  const amountAtomic = new BN(Math.round(Number(amountStablecoin) * 10 ** STABLECOIN_DECIMALS));
  if (amountAtomic.lten(0)) die('--amount-stablecoin must be positive');

  const connection = rpcConnection(rpcUrl);

  console.log(`investor          ${investorKeypair.publicKey}`);
  console.log(`amount            ${amountStablecoin} stablecoin (${amountAtomic} atomic)`);

  console.log('=== building deposit proposal via investor-backend ===');
  const built = await postJson(
    `${investorBackendUrl}/v1/transactions/deposit/build`,
    {
      investor: investorKeypair.publicKey.toBase58(),
      amountAtomic: amountAtomic.toString(),
      // Without Privy (CI) the backend records nothing and ignores the token and name; with
      // Privy (devnet) a deposit build needs the caller's Privy identity (wallet linked to the
      // DID, subject type chosen) or answers 401 / 409 / 502 / 503.
      documentAcknowledgements: DEPOSIT_DOCUMENTS.map((document) => ({ document })),
      typedName: 'Local Investor',
    },
    {
      'Idempotency-Key': randomUUID(),
      ...(privyAccessToken ? { Authorization: `Bearer ${privyAccessToken}` } : {}),
    }
  );
  console.log(`proposal          ${built.proposal}`);

  // investor-backend builds v1 transactions on the investor's durable nonce, which
  // web3.js 1.x can't read.
  const tx = getTransactionDecoder().decode(Buffer.from(built.transaction, 'base64'));
  // A copy: kit 6.9's signBytes signs a view's whole buffer when the view starts at byte 0,
  // which a decoded v1 message can, so it would sign the signatures too.
  const signed = await partiallySignTransaction([await createKeyPairFromBytes(investorKeypair.secretKey)], {
    ...tx,
    messageBytes: tx.messageBytes.slice() as unknown as typeof tx.messageBytes,
  });
  const depositSig = await connection.sendRawTransaction(new Uint8Array(getTransactionEncoder().encode(signed)));
  await connection.confirmTransaction(
    {
      signature: depositSig,
      nonceAccountPubkey: new PublicKey(built.durableNonce.account),
      nonceValue: built.recentBlockhash,
      minContextSlot: built.durableNonce.minContextSlot,
    },
    'confirmed'
  );
  console.log(`create_investment_proposal tx=${depositSig}`);

  console.log(
    `=== deposit proposal created (still pending): ${investorKeypair.publicKey} deposited ${amountStablecoin} stablecoin — ` +
      'run local-settlement.sh to settle it ==='
  );

  console.log('=== looking up the proposal via indexer-query ===');
  const proposals = await getJson(`${indexerQueryUrl}/api/curator/proposals?investor=${investorKeypair.publicKey.toBase58()}&proposalType=deposit`);
  console.log(JSON.stringify(proposals, null, 2));
}

main().catch((e) => die(`${e}`));
