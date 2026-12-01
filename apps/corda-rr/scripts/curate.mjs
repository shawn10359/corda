#!/usr/bin/env node
/* ──────────────────────────────────────────────────────────────────────────
   curate.mjs — stand-in curator. Settles every Pending/Accepted
   InvestmentProposal that the protocol simulator won't touch.

   Why this script exists: the protocol's `simulator.ts` only batches
   its own 8 personas. External investors (i.e., real wallets that
   deposit via the UI) are skipped by design — see
   `corda-protocol-mvp/scripts/simulator.ts` line ~659 where the
   simulator `continue`s past any proposal whose investor isn't
   in its persona list. Without curate.mjs, UI-driven deposits sit
   Pending forever.

   On this dev stack the vault's `authority` is the admin keypair
   (no RBAC rotation), so we sign `settle_investment` directly with
   `corda-protocol-mvp/.keys/payer.json`. In production the same call
   would go through the RBAC `settle_investment` proxy.

   We skip the `transfer_to_tokenizer` (offramp) step on purpose:
   `settle_investment` accepts `ProposalStatus::Pending` directly
   (see settle_investment.rs:34), so we can settle in-vault USDC
   without first sending it out to an off-chain venue. Mints vTokens
   to investor + distributes entry fee to fee_recipient + sets
   proposal.status = Settled.

   Usage:
     # one-shot for a single investor (settles all of their pendings)
     node scripts/curate.mjs <investor-pubkey>

     # one-shot for one specific proposal_id
     node scripts/curate.mjs <investor-pubkey> --proposal-id 3

     # daemon mode — poll every 3s, settle anything that goes Pending
     node scripts/curate.mjs <investor-pubkey> --watch
     node scripts/curate.mjs --all --watch              # everyone's pendings
     node scripts/curate.mjs --all --watch --interval 5 # every 5s

   Env (defaults for the dev stack):
     CORDA_PROTOCOL_DIR        (default: ../corda-protocol-mvp)
     SOLANA_RPC_URL            (default: http://127.0.0.1:8899)
     VAULT_PROGRAM_ID          (default: EMDZftq…)
     VAULT_ID                  (default: 42)
   ────────────────────────────────────────────────────────────────────────── */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

/* Load .env.local from the repo root so the script picks up the
   freshly-wired VAULT_PROGRAM_ID after every local bring-up.
   Node CLI scripts don't read dotenv files automatically
   the way Vite does, and the old hardcoded fallback further down
   silently masks drift when target/ is wiped and the keypair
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
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from './token-shim.mjs';

// Single-byte instruction discriminators on this branch (from
// target/idl). Not the 8-byte Anchor account discriminators below.
const SETTLE_INVESTMENT_DISC = 12;
const SETTLE_REDEMPTION_DISC = 21;

// Anchor 8-byte account discriminators (target/idl). Used to filter
// `getProgramAccounts` precisely so we ignore other account types
// in the program.
const INVESTMENT_PROPOSAL_DISC = Uint8Array.from([70, 175, 231, 206, 215, 126, 205, 46]);
const REDEMPTION_PROPOSAL_DISC = Uint8Array.from([207, 172, 52, 24, 225, 176, 18, 126]);

// Vault account pubkey-field offsets (Vault is repr(C); see
// src/lib/chain/vault-reads.ts for the source of truth).
const VAULT_OFF = {
  stablecoin_mint: 344,
  vtoken_mint: 376,
  stablecoin_vault: 408,
  fee_recipient: 472,
  // Oracle bundle — passed as `remaining_accounts` to settle_investment
  // when no deposit_snapshot is provided (resolve_price → live oracle).
  // `get_vtoken_price_in_usdc` queries both pairs, so both must be passed.
  vtoken_oracle_wrapper_config: 536,
  vtoken_price_feed: 568,
  stablecoin_oracle_wrapper_config: 600,
  stablecoin_price_feed: 632,
};

// Proposal account offsets (see src/lib/chain/idl/vault.json).
// Both proposal types share the first three fields (bump, vault,
// investor) but RedemptionProposal has an extra `vtoken_amount`
// before `expected_stablecoin_amount`, pushing status/proposal_id later.
const PROP_OFF = {
  // InvestmentProposal — outer fields
  vault: 9,
  investor: 41,
  stablecoin_amount: 73,
  status: 97, // 1-byte ProposalStatus enum: Pending=0, Accepted=1, Rejected=2, Settled=3
  proposal_id: 98,
  netted_stablecoin: 106,
};

const RED_OFF = {
  vault: 9,
  investor: 41,
  vtoken_amount: 73,
  expected_stablecoin_amount: 81,
  status: 105,
  proposal_id: 106,
};

const here = path.dirname(fileURLToPath(import.meta.url));
const rrDir = path.resolve(here, '..');
const protoDir = process.env.CORDA_PROTOCOL_DIR ?? path.resolve(rrDir, '..', 'corda-protocol-mvp');
const rpcUrl = process.env.SOLANA_RPC_URL ?? 'http://127.0.0.1:8899';
const programId = new PublicKey(process.env.VAULT_PROGRAM_ID ?? 'EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa');
// The vault pins the oracle wrapper to a compile-time id, so it is not read
// from the vault account; it must match the program the vault was built against.
const oracleWrapperProgramId = new PublicKey(process.env.ORACLE_WRAPPER_PROGRAM_ID ?? 'HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob');
const vaultId = BigInt(process.env.VAULT_ID ?? '42');

// ── arg parsing ────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = { watch: false, all: false, intervalSecs: 3, proposalId: null, investor: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--watch') args.watch = true;
    else if (a === '--all') args.all = true;
    else if (a === '--interval') args.intervalSecs = Number(argv[++i]);
    else if (a === '--proposal-id') args.proposalId = BigInt(argv[++i]);
    else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) args.investor = new PublicKey(a);
    else if (a === '-h' || a === '--help') {
      showUsage();
      process.exit(0);
    } else {
      console.error(`unknown arg: ${a}`);
      showUsage();
      process.exit(2);
    }
  }
  if (!args.all && !args.investor) {
    console.error('usage: node scripts/curate.mjs <investor-pubkey> [--watch] [--all] [--interval secs] [--proposal-id N]');
    process.exit(2);
  }
  if (args.all && args.proposalId !== null) {
    console.error('error: --all and --proposal-id are mutually exclusive');
    process.exit(2);
  }
  if (!Number.isFinite(args.intervalSecs) || args.intervalSecs < 1) {
    console.error('error: --interval must be >= 1');
    process.exit(2);
  }
  return args;
}

function showUsage() {
  console.error(`usage:
  node scripts/curate.mjs <investor-pubkey>                # one-shot for one wallet
  node scripts/curate.mjs <investor-pubkey> --proposal-id N
  node scripts/curate.mjs <investor-pubkey> --watch        # poll + settle this wallet
  node scripts/curate.mjs --all --watch [--interval secs]  # poll + settle EVERY pending`);
}

const ARGS = parseArgs(process.argv.slice(2));

const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const loadKeypair = (p) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, 'utf8'))));

const STATUS_NAMES = ['Pending', 'Accepted', 'Rejected', 'Settled', 'Cancelled', 'Expired'];
const ts = () => new Date().toISOString().slice(11, 19);

async function main() {
  const admin = loadKeypair(path.join(protoDir, '.keys', 'payer.json'));
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), u64(vaultId)], programId);
  const conn = new Connection(rpcUrl, 'confirmed');

  const vaultInfo = await conn.getAccountInfo(vault);
  if (!vaultInfo) throw new Error(`vault not found at ${vault.toBase58()} — is the stack up?`);
  const pk = (off) => new PublicKey(vaultInfo.data.subarray(off, off + 32));
  // Vault PDA owns a vToken ATA used as the temporary holding spot
  // for vTokens during redemption — settle_redemption pulls them
  // back to the vtoken_vault then burns from there. Layout offset
  // 440 per src/lib/chain/vault-reads.ts.
  const ctx = {
    conn,
    admin,
    vault,
    stablecoinMint: pk(VAULT_OFF.stablecoin_mint),
    vtokenMint: pk(VAULT_OFF.vtoken_mint),
    stablecoinVault: pk(VAULT_OFF.stablecoin_vault),
    vtokenVault: pk(440),
    feeRecipient: pk(VAULT_OFF.fee_recipient),
    oracleProgram: oracleWrapperProgramId,
    vtokenOracleConfig: pk(VAULT_OFF.vtoken_oracle_wrapper_config),
    vtokenPriceFeed: pk(VAULT_OFF.vtoken_price_feed),
    stablecoinOracleConfig: pk(VAULT_OFF.stablecoin_oracle_wrapper_config),
    stablecoinPriceFeed: pk(VAULT_OFF.stablecoin_price_feed),
  };

  console.log(`vault            ${vault.toBase58()}`);
  console.log(`authority/admin  ${admin.publicKey.toBase58()}`);
  console.log(`vtoken_mint      ${ctx.vtokenMint.toBase58()}`);
  console.log(`fee_recipient    ${ctx.feeRecipient.toBase58()}`);
  if (ARGS.watch) {
    const target = ARGS.all ? 'ALL investors' : `investor=${ARGS.investor.toBase58()}`;
    console.log(`mode             watch (${target}, every ${ARGS.intervalSecs}s) — Ctrl-C to stop\n`);
  } else {
    console.log('');
  }

  let lifetimeSettled = 0;
  let lifetimeFailed = 0;

  // Each tick: enumerate pending proposals, settle each. In watch
  // mode we loop forever; otherwise we run one tick and exit.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const pendings = ARGS.all ? await listAllPendingProposals(conn, vault) : await listInvestorPendingProposals(conn, vault, ARGS.investor, ARGS.proposalId);

    if (pendings.length === 0) {
      if (!ARGS.watch) {
        console.log('nothing to settle.');
        break;
      }
      // In watch mode stay quiet during idle ticks — single dot per
      // tick is enough signal that we're alive.
      process.stdout.write('.');
    } else {
      if (ARGS.watch) process.stdout.write('\n'); // break the dot line
      console.log(`[${ts()}] tick — ${pendings.length} pending proposal(s) to settle`);
      for (const p of pendings) {
        const amount = p.kind === 'invest' ? `usdc=$${p.usdc}` : `vt=${p.vtoken}→$${p.usdc}`;
        const tag = `${p.kind} id=${p.proposalId} investor=${p.investor.toBase58().slice(0, 8)}… ${amount} status=${p.statusName}`;
        try {
          const sig = await settleOne(ctx, p);
          console.log(`  ✓ settled  ${tag}  tx=${sig.slice(0, 12)}…`);
          lifetimeSettled++;
        } catch (err) {
          console.error(`  ✗ failed   ${tag}: ${err.message ?? err}`);
          if (err.logs) console.error('    ' + err.logs.slice(-3).join('\n    '));
          lifetimeFailed++;
        }
      }
    }

    if (!ARGS.watch) break;
    await sleep(ARGS.intervalSecs * 1000);
  }

  if (ARGS.watch) {
    console.log(`\n── stopped ── settled=${lifetimeSettled} failed=${lifetimeFailed}`);
  }
}

/**
 * For a single investor, walk proposal_ids 1..MAX for BOTH the
 * investment and redemption seeds. Cheaper than `getProgramAccounts`
 * when we know the investor and just want their pendings — and
 * survives without RPC index hints.
 */
async function listInvestorPendingProposals(conn, vault, investor, onlyId) {
  const out = [];
  for (const kind of ['invest', 'redeem']) {
    const seed = kind === 'invest' ? 'investment_proposal' : 'redemption_proposal';
    for (let id = 1; id <= 64; id++) {
      if (onlyId !== null && BigInt(id) !== onlyId) continue;
      const [proposal] = PublicKey.findProgramAddressSync([Buffer.from(seed), vault.toBuffer(), investor.toBuffer(), u64(id)], programId);
      const info = await conn.getAccountInfo(proposal);
      if (!info) continue;
      const decoded = decodeProposal(kind, info.data, proposal, investor);
      if (decoded.status !== 0 && decoded.status !== 1) continue;
      out.push(decoded);
    }
  }
  return out;
}

/**
 * Enumerate every Pending/Accepted Investment- AND RedemptionProposal
 * on chain for this vault — used in `--all` mode. Two parallel
 * `getProgramAccounts` calls (one per type discriminator), both
 * scoped to our vault PDA at offset 9.
 */
async function listAllPendingProposals(conn, vault) {
  const [invAccts, redAccts] = await Promise.all([
    conn.getProgramAccounts(programId, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: encodeBytesBase58(INVESTMENT_PROPOSAL_DISC) } }, { memcmp: { offset: PROP_OFF.vault, bytes: vault.toBase58() } }],
    }),
    conn.getProgramAccounts(programId, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: encodeBytesBase58(REDEMPTION_PROPOSAL_DISC) } }, { memcmp: { offset: RED_OFF.vault, bytes: vault.toBase58() } }],
    }),
  ]);
  const out = [];
  for (const { pubkey, account } of invAccts) {
    const investor = new PublicKey(account.data.subarray(PROP_OFF.investor, PROP_OFF.investor + 32));
    const decoded = decodeProposal('invest', account.data, pubkey, investor);
    if (decoded.status !== 0 && decoded.status !== 1) continue;
    out.push(decoded);
  }
  for (const { pubkey, account } of redAccts) {
    const investor = new PublicKey(account.data.subarray(RED_OFF.investor, RED_OFF.investor + 32));
    const decoded = decodeProposal('redeem', account.data, pubkey, investor);
    if (decoded.status !== 0 && decoded.status !== 1) continue;
    out.push(decoded);
  }
  // Settle oldest first across both kinds — fairer ordering when
  // many pile up. (proposal_id is per-investor-per-kind so ordering
  // isn't perfect, but it's a reasonable heuristic on a dev stack.)
  out.sort((a, b) => Number(a.proposalId - b.proposalId));
  return out;
}

function decodeProposal(kind, data, pda, investor) {
  if (kind === 'invest') {
    const status = data.readUInt8(PROP_OFF.status);
    return {
      kind,
      pda,
      investor,
      proposalId: data.readBigUInt64LE(PROP_OFF.proposal_id),
      usdc: Number(data.readBigUInt64LE(PROP_OFF.stablecoin_amount)) / 1e6,
      vtoken: 0,
      status,
      statusName: STATUS_NAMES[status] ?? `?${status}`,
    };
  }
  // redeem
  const status = data.readUInt8(RED_OFF.status);
  return {
    kind,
    pda,
    investor,
    proposalId: data.readBigUInt64LE(RED_OFF.proposal_id),
    vtoken: Number(data.readBigUInt64LE(RED_OFF.vtoken_amount)) / 1e6,
    usdc: Number(data.readBigUInt64LE(RED_OFF.expected_stablecoin_amount)) / 1e6,
    status,
    statusName: STATUS_NAMES[status] ?? `?${status}`,
  };
}

async function settleOne(ctx, p) {
  return p.kind === 'invest' ? settleInvestment(ctx, p) : settleRedemption(ctx, p);
}

async function settleInvestment(ctx, p) {
  const investorVtoken = getAssociatedTokenAddressSync(ctx.vtokenMint, p.investor, false, TOKEN_PROGRAM_ID);
  const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
  const tx = new Transaction().add(
    // Ensure investor's vToken ATA exists; settle mints into it. Idempotent.
    createAssociatedTokenAccountIdempotentInstruction(ctx.admin.publicKey, investorVtoken, p.investor, ctx.vtokenMint, TOKEN_PROGRAM_ID),
    new TransactionInstruction({
      programId,
      data: Buffer.from([SETTLE_INVESTMENT_DISC]),
      keys: [
        meta(ctx.vault, false, true), // vault
        meta(ctx.admin.publicKey, true, false), // authority (signer)
        meta(p.pda, false, true), // proposal
        meta(p.investor, false, false), // investor (read-only)
        meta(investorVtoken, false, true), // investor_vtoken
        meta(ctx.stablecoinVault, false, true), // stablecoin_vault
        meta(ctx.stablecoinMint, false, false), // stablecoin_mint
        meta(ctx.vtokenMint, false, true), // vtoken_mint
        meta(ctx.feeRecipient, false, true), // fee_recipient
        meta(TOKEN_PROGRAM_ID, false, false), // token_program
        // deposit_snapshot is `Option<Account>` — slot must be
        // present; we pass the program ID as the "None" placeholder
        // so resolve_price falls back to the live oracle.
        meta(programId, false, false),
        // remaining_accounts: oracle bundle for resolve_price. Both the
        // vToken and USDC (config, feed) pairs are required.
        meta(ctx.oracleProgram, false, false),
        meta(ctx.vtokenOracleConfig, false, false),
        meta(ctx.vtokenPriceFeed, false, false),
        meta(ctx.stablecoinOracleConfig, false, false),
        meta(ctx.stablecoinPriceFeed, false, false),
      ],
    })
  );
  tx.feePayer = ctx.admin.publicKey;
  return sendAndConfirmTransaction(ctx.conn, tx, [ctx.admin]);
}

async function settleRedemption(ctx, p) {
  // Where the investor receives the USDC payout. Their USDC ATA is
  // created during whitelist; createIdempotent here so curate.mjs
  // also works against wallets that were funded out-of-band.
  const investorStablecoin = getAssociatedTokenAddressSync(ctx.stablecoinMint, p.investor, false, TOKEN_PROGRAM_ID);
  const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
  const tx = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(ctx.admin.publicKey, investorStablecoin, p.investor, ctx.stablecoinMint, TOKEN_PROGRAM_ID),
    new TransactionInstruction({
      programId,
      data: Buffer.from([SETTLE_REDEMPTION_DISC]),
      keys: [
        meta(ctx.vault, false, true), // vault
        meta(ctx.admin.publicKey, true, true), // authority (signer + writable per IDL)
        meta(p.pda, false, true), // proposal
        meta(p.investor, false, false), // investor (read-only)
        meta(investorStablecoin, false, true), // investor_stablecoin (payout target)
        meta(ctx.stablecoinVault, false, true), // stablecoin_vault
        meta(ctx.stablecoinMint, false, false), // stablecoin_mint
        meta(ctx.vtokenVault, false, true), // vtoken_vault (holds the redeemed vTokens)
        meta(ctx.vtokenMint, false, true), // vtoken_mint (writable — burn)
        meta(ctx.feeRecipient, false, true), // fee_recipient (exit-fee skim)
        meta(TOKEN_PROGRAM_ID, false, false), // token_program
        // redemption_snapshot is optional — placeholder = programId
        // ("None") so resolve_price walks the live oracle below.
        meta(programId, false, false),
        // remaining_accounts: oracle bundle for resolve_price. Both the
        // vToken and USDC (config, feed) pairs are required.
        meta(ctx.oracleProgram, false, false),
        meta(ctx.vtokenOracleConfig, false, false),
        meta(ctx.vtokenPriceFeed, false, false),
        meta(ctx.stablecoinOracleConfig, false, false),
        meta(ctx.stablecoinPriceFeed, false, false),
      ],
    })
  );
  tx.feePayer = ctx.admin.publicKey;
  return sendAndConfirmTransaction(ctx.conn, tx, [ctx.admin]);
}

/**
 * Encode raw bytes to base58 for use in `memcmp.bytes`. Web3.js's
 * GetProgramAccountsFilter expects base58 — for pubkeys we'd use
 * `PublicKey.toBase58()`, but the 8-byte account discriminator
 * isn't a pubkey so we have to encode it ourselves. Minimal
 * implementation since this is a CLI tool; @solana/web3.js pulls
 * in bs58 transitively but it's not a direct dep.
 */
function encodeBytesBase58(bytes) {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  // Count leading zero bytes — those become leading "1"s in base58.
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  // Convert from base-256 to base-58 by repeated long division.
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = '';
  for (let i = 0; i < zeros; i++) out += '1';
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

// Graceful Ctrl-C in watch mode.
process.on('SIGINT', () => {
  console.log('\n[curate] interrupted — exiting.');
  process.exit(0);
});

main().catch((e) => {
  console.error('\ncurate failed:', e.message ?? e);
  if (e.logs) console.error(e.logs.join('\n'));
  process.exit(1);
});
