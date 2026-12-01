/**
 * Settles whatever deposit proposals are currently PENDING on the local
 * vault.
 *
 * Drives the deposit settlement snapshot (create → add → seal → batched off-ramp →
 * one per-investor settle → close) through curator-backend's RBAC proxy. Every step
 * goes through .../prepare — the backend hands back an unsigned transaction, this
 * script signs it with `--curator-keypair` and submits it — which is what the curator
 * UI does when a wallet is connected in the browser. The keypair therefore has to be
 * the wallet the local deployment's `custodiedSigners` names, since that is who
 * rbac granted the proxied instructions to.
 *
 * Each settle-investment call takes one investor's explicit EPIC amount. This script
 * computes those values with the same fixed-point math as the investor flow, sourced
 * from investor-backend's GET /v1/vault/{id} response (entryFeeBps, vtokenPrice)
 * rather than reading raw oracle accounts directly.
 *
 * Usage: npx tsx scripts/local/local-settlement-via-services.ts \
 *   --curator-keypair=<path> \
 *   --curator-backend-url=<url> \
 *   --investor-backend-url=<url> \
 *   --rpc-url=<url> \
 *   --vault-id=<n> \
 *   --vault-program-id=<pubkey>
 *   [--limit=<n>]
 *
 * `--indexer-query-url` is optional on localnet. When the private indexer is
 * not running, pending proposals are read directly from the deployed vault
 * program account data instead.
 */

import * as fs from 'fs';

import { BN } from '@anchor-lang/core';
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';

import { die, parseFlags, readKeypairFile, requireFlag, rpcConnection } from '../lib/common';

const VAULT_SEED = Buffer.from('vault');
const DEPOSIT_SNAPSHOT_SEED = Buffer.from('deposit_snapshot');
const STABLECOIN_DECIMALS = 6;
const PRICE_PRECISION = 1_000_000;
const MAX_SETTLEMENT_BATCH_SIZE = 8;

const USAGE =
  'local-settlement-via-services.ts --curator-keypair=<path> --curator-backend-url=<url> ' +
  '--investor-backend-url=<url> --rpc-url=<url> --vault-id=<n> --vault-program-id=<pubkey> ' +
  '[--indexer-query-url=<url>]';

const INVESTMENT_PROPOSAL_DISCRIMINATOR = Buffer.from([70, 175, 231, 206, 215, 126, 205, 46]);

function isInvestmentProposal(data: Buffer): boolean {
  for (let i = 0; i < INVESTMENT_PROPOSAL_DISCRIMINATOR.length; i++) {
    if (data[i] !== INVESTMENT_PROPOSAL_DISCRIMINATOR[i]) return false;
  }
  return true;
}

async function loadPendingDepositsFromRpc(connection: Connection, vaultProgramId: PublicKey, vaultPda: PublicKey): Promise<any[]> {
  const accounts = await connection.getProgramAccounts(vaultProgramId, { commitment: 'confirmed' });
  return (
    accounts
      .filter(({ account }) => isInvestmentProposal(account.data))
      .map(({ pubkey, account }) => {
        const data = account.data;
        const snapshotOptionTag = data[8 + 106];
        const snapshotId = snapshotOptionTag === 0 ? null : snapshotOptionTag === 1 ? data.readBigUInt64LE(8 + 107).toString() : 'invalid';
        return {
          investor: new PublicKey(data.subarray(8 + 33, 8 + 65)).toBase58(),
          proposal_account: pubkey.toBase58(),
          proposal_id: data.readBigUInt64LE(8 + 90).toString(),
          deposit_usdc_amount_raw: data.readBigUInt64LE(8 + 65).toString(),
          status: data[8 + 89],
          snapshot_id: snapshotId,
          vault: new PublicKey(data.subarray(8 + 1, 8 + 33)).toBase58(),
        };
      })
      // A proposal stays Pending after it has been registered in an open or
      // ready-to-settle snapshot. Those proposals must be resumed through that
      // snapshot, not added to a new one.
      .filter((proposal) => proposal.vault === vaultPda.toBase58() && proposal.status === 0 && proposal.snapshot_id === null)
      .sort((left, right) => {
        const difference = BigInt(right.proposal_id) - BigInt(left.proposal_id);
        return difference > 0n ? 1 : difference < 0n ? -1 : 0;
      })
  );
}

async function getJson(url: string, timeoutMs = 10_000): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) die(`GET ${url} failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

/**
 * curator-ui's flow for an admin/curator action: POST .../prepare for an unsigned
 * transaction, add the curator signature, submit it and wait for confirmation.
 * The backend has already signed as the fee payer, so `wallet` only has to
 * authorize the vault operation.
 *
 * A prepared action may come back as several transactions, in which case they are
 * submitted in order and the last signature is returned.
 */
async function prepareSignAndSubmit(
  connection: Connection,
  curatorBackendUrl: string,
  wallet: Keypair,
  routePath: string,
  body: Record<string, unknown>
): Promise<string> {
  const walletAddress = wallet.publicKey.toBase58();
  const url = `${curatorBackendUrl}${routePath}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-curator-address': walletAddress },
    body: JSON.stringify({ walletAddress, ...body }),
  });
  const text = await res.text();
  if (!res.ok) die(`POST ${url} failed (${res.status}): ${text}`);
  const prepared = JSON.parse(text);

  const encoded: string[] = prepared.steps?.length ? prepared.steps.map((step: { transaction: string }) => step.transaction) : [prepared.transaction];

  let signature = '';
  for (const transaction of encoded) {
    const tx = Transaction.from(Buffer.from(transaction, 'base64'));
    tx.partialSign(wallet);
    signature = await connection.sendRawTransaction(tx.serialize());
    await connection.confirmTransaction(signature, 'confirmed');
  }
  return signature;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const curatorKeypairPath = requireFlag(flags, 'curator-keypair', USAGE);
  if (!fs.existsSync(curatorKeypairPath)) die(`curator keypair not found: ${curatorKeypairPath}`);
  const curatorWallet: Keypair = readKeypairFile(curatorKeypairPath);
  const curatorBackendUrl = requireFlag(flags, 'curator-backend-url', USAGE);
  const investorBackendUrl = requireFlag(flags, 'investor-backend-url', USAGE);
  const indexerQueryUrl = flags['indexer-query-url']?.replace(/\/$/, '');
  const rpcUrl = requireFlag(flags, 'rpc-url', USAGE);
  const vaultId = new BN(requireFlag(flags, 'vault-id', USAGE));
  const vaultProgramId = new PublicKey(requireFlag(flags, 'vault-program-id', USAGE));
  const limit = flags.limit ? Number(flags.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    die('--limit must be a positive integer');
  }

  const connection = rpcConnection(rpcUrl);
  const [vaultPda] = PublicKey.findProgramAddressSync([VAULT_SEED, vaultId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);
  console.log(`vault             ${vaultPda}`);

  let indexedItems: any[] = [];
  if (indexerQueryUrl) {
    console.log('=== finding pending deposits via indexer-query ===');
    try {
      const pending = await getJson(`${indexerQueryUrl}/api/curator/proposals?status=pending&proposalType=deposit&vault=${vaultPda.toBase58()}`);
      indexedItems = pending.items ?? [];
    } catch (error) {
      console.log(`indexer unavailable (${error instanceof Error ? error.message : String(error)}); using local vault accounts`);
    }
  }
  console.log('=== reading pending deposits from the local vault program ===');
  let items: any[];
  try {
    const rpcItems = await loadPendingDepositsFromRpc(connection, vaultProgramId, vaultPda);
    const indexedByProposal = new Map(indexedItems.map((item) => [item.proposal_account, item]));
    items = rpcItems.map((item) => ({ ...indexedByProposal.get(item.proposal_account), ...item }));
  } catch (error) {
    if (!indexedItems.length) throw error;
    console.log(`local vault scan failed (${error instanceof Error ? error.message : String(error)}); using indexer rows`);
    items = indexedItems;
  }
  if (items.length === 0) {
    console.log('=== no pending deposits to settle ===');
    return;
  }
  if (limit !== undefined) items = items.slice(0, limit);
  if (items.length > MAX_SETTLEMENT_BATCH_SIZE) {
    die(`select at most ${MAX_SETTLEMENT_BATCH_SIZE} deposits for one settlement review`);
  }
  console.log(`found ${items.length} pending deposit(s): ${items.map((i) => `${i.investor} (${i.proposal_account})`).join(', ')}`);

  const proposalAddresses = items.map((i) => i.proposal_account as string);

  const snapshotId = new BN(Date.now());
  const [snapshotPda] = PublicKey.findProgramAddressSync([DEPOSIT_SNAPSHOT_SEED, vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)], vaultProgramId);
  console.log(`snapshot          ${snapshotPda} (id ${snapshotId})`);

  console.log('=== create_deposit_snapshot ===');
  await prepareSignAndSubmit(connection, curatorBackendUrl, curatorWallet, '/api/curator/transactions/proxy/create-deposit-snapshot/prepare', {
    snapshotId: snapshotId.toString(),
  });

  console.log('=== add_to_deposit_snapshot ===');
  await prepareSignAndSubmit(connection, curatorBackendUrl, curatorWallet, '/api/curator/transactions/proxy/add-to-deposit-snapshot/prepare', {
    snapshotAddress: snapshotPda.toBase58(),
    proposalAddresses,
  });

  console.log('=== seal_deposit_snapshot ===');
  await prepareSignAndSubmit(connection, curatorBackendUrl, curatorWallet, '/api/curator/transactions/proxy/seal-deposit-snapshot/prepare', {
    snapshotAddress: snapshotPda.toBase58(),
  });

  console.log(`=== transfer_to_tokenizer_batch (${proposalAddresses.length} proposals) ===`);
  await prepareSignAndSubmit(connection, curatorBackendUrl, curatorWallet, '/api/curator/transactions/proxy/transfer-to-tokenizer-batch/prepare', {
    proposalAddresses,
  });

  console.log("=== computing each investor's EPIC amount (via investor-backend /v1/vault) ===");
  const vault = await getJson(`${investorBackendUrl}/v1/vault/${vaultId.toString()}`);
  if (vault.vtokenPriceDecimals !== STABLECOIN_DECIMALS) {
    die(
      `unexpected vtokenPriceDecimals ${vault.vtokenPriceDecimals} (expected ${STABLECOIN_DECIMALS}) — ` +
        'the fixed-point math below assumes PRICE_PRECISION (1e6) scaling'
    );
  }
  const entryFeeBps = new BN(vault.entryFeeBps);
  const vtokenPrice = new BN(vault.vtokenPrice);
  console.log(`entryFeeBps=${entryFeeBps} vtokenPrice=${vtokenPrice}`);

  const settlementSignatures: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const proposalAddress = proposalAddresses[index];
    const stablecoinAmount = new BN(String(items[index].deposit_usdc_amount_raw ?? '0'));
    const entryFee = stablecoinAmount.mul(entryFeeBps).div(new BN(10_000));
    const netStablecoin = stablecoinAmount.sub(entryFee);
    const investorVtokens = netStablecoin.mul(new BN(PRICE_PRECISION)).div(vtokenPrice);
    if (investorVtokens.lte(new BN(0))) die(`computed non-positive vToken allocation for proposal ${proposalAddress}`);

    console.log(`=== settle_investment ${index + 1}/${items.length} (${investorVtokens} EPIC atomic units) ===`);
    const signature = await prepareSignAndSubmit(connection, curatorBackendUrl, curatorWallet, '/api/curator/transactions/proxy/settle-investment/prepare', {
      proposalAddress,
      investorVtokens: investorVtokens.toString(),
      depositSnapshotAddress: snapshotPda.toBase58(),
    });
    settlementSignatures.push(signature);
    console.log(`settled ${proposalAddress} · signature ${signature}`);
  }

  console.log('=== discard_deposit_snapshot (close completed batch) ===');
  const closeSignature = await prepareSignAndSubmit(
    connection,
    curatorBackendUrl,
    curatorWallet,
    '/api/curator/transactions/proxy/discard-deposit-snapshot/prepare',
    { snapshotAddress: snapshotPda.toBase58() }
  );

  console.log(`=== settlement complete: ${items.length} deposit(s) settled in individual transactions ===`);
  console.log(`settlement signatures ${settlementSignatures.join(', ')}`);
  console.log(`close signature       ${closeSignature}`);

  if (indexerQueryUrl) {
    console.log('=== confirming via indexer-query (now SETTLED) ===');
    try {
      const settled = await getJson(`${indexerQueryUrl}/api/curator/proposals?status=settled&proposalType=deposit&vault=${vaultPda.toBase58()}`);
      console.log(JSON.stringify(settled, null, 2));
    } catch (error) {
      console.log(`indexer confirmation skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

main().catch((e) => die(`${e}`));
