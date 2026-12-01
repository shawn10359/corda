/* ══════════════════════════════════════════════════════════════
   ON-CHAIN PROPOSAL READS  (server-side, loader-only)
   ------------------------------------------------------------
   Bypasses the indexer for the per-investor activity feed.

   Why: the corda-protocol-mvp indexer (branch
   `indexer-events-processing`) has a race in `DbIngestionRepository`
   that drops vault decoder rows when the same signature arrives
   from a second program WebSocket subscription first. When a
   `create_investment_proposal` tx (vault outer ix + token CPI) or
   a `settle_investment` tx (token CPI for mintTo / transferChecked)
   loses that race, the only row that lands in `indexed_activity`
   is the token-program side — the `deposit_event` post-processor
   then has nothing to derive from. Simulator deposits sometimes
   win, real user deposits lose enough of the time to render the
   activity feed empty.

   Until the upstream dedup is fixed, we read the
   `InvestmentProposal` and `RedemptionProposal` PDAs directly via
   `getProgramAccounts` with a memcmp filter on the investor pubkey.
   The PDA accounts are the source of truth: status, amounts and
   timestamps all live there, with no derivation step in between.

   Returns null on RPC failure so callers can fall back gracefully.
   ══════════════════════════════════════════════════════════════ */

import { PublicKey } from '@solana/web3.js';
import type { PortfolioTransaction } from '@/lib/types';
import { getConnection } from '@/lib/chain/connection';
import { getVaultProgramId, getVaultId } from '@/lib/chain/program-ids';
import { deriveVaultPda } from '@/lib/chain/pdas';

// ── On-chain account layouts ────────────────────────────────────
// 8-byte Anchor account discriminators (from idl/vault.json). Used
// both to filter `getProgramAccounts` and to route decoding.
// idl-contract.test.ts asserts these (and the offsets below) against
// the generated IDL.
export const INVESTMENT_PROPOSAL_DISC = Uint8Array.from([70, 175, 231, 206, 215, 126, 205, 46]);
export const REDEMPTION_PROPOSAL_DISC = Uint8Array.from([207, 172, 52, 24, 225, 176, 18, 126]);

/** Byte offsets within `InvestmentProposal` (incl. the 8-byte
 *  discriminator and the 1-byte `bump`). Order: vault, investor,
 *  stablecoin_amount, created_at, updated_at, status, proposal_id,
 *  netted_stablecoin. */
export const INV_OFF = {
  vault: 9,
  investor: 41,
  stablecoinAmount: 73,
  createdAt: 81,
  updatedAt: 89,
  status: 97,
  proposalId: 98,
} as const;

/** Byte offsets within `RedemptionProposal`. Same prefix as
 *  InvestmentProposal up to `investor`, then an extra
 *  `expected_stablecoin_amount` u64 pushes status/proposal_id later. */
export const RED_OFF = {
  vault: 9,
  investor: 41,
  vtokenAmount: 73,
  expectedStablecoinAmount: 81,
  createdAt: 89,
  updatedAt: 97,
  status: 105,
  proposalId: 106,
} as const;

/** Investor pubkey lives at the SAME offset (41) on both proposal
 *  account types, so one memcmp filter covers both — we route by
 *  discriminator after fetching. */
const INVESTOR_OFFSET_COMMON = 41;

const ATOMIC = 1_000_000;

/** On-chain ProposalStatus enum (u8). */
type ProposalStatus = 'Pending' | 'Accepted' | 'Rejected' | 'Settled' | 'Cancelled' | 'Expired';
export const STATUS_NAMES: ProposalStatus[] = ['Pending', 'Accepted', 'Rejected', 'Settled', 'Cancelled', 'Expired'];

function decodeStatus(byte: number): ProposalStatus | 'Unknown' {
  return STATUS_NAMES[byte] ?? 'Unknown';
}

function bufferEqualsBytes(buf: Buffer, bytes: Uint8Array, offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function tsFromUnix(epochSeconds: bigint): string {
  // i64 fits comfortably as JS number for any realistic chain timestamp.
  return new Date(Number(epochSeconds) * 1000).toISOString();
}

/** Maps an on-chain status byte to the UI's PortfolioTransaction
 *  status. Rejected / Cancelled / Expired don't have a dedicated
 *  bucket in the current type, so we surface them as "completed"
 *  with the side-effect amount of 0 — they still belong in history,
 *  just not in the pending lane. */
function statusToPortfolio(s: ProposalStatus | 'Unknown'): 'completed' | 'processing' {
  return s === 'Pending' || s === 'Accepted' ? 'processing' : 'completed';
}

interface DecodedInvestmentProposal {
  proposalId: bigint;
  stablecoinAmount: bigint;
  status: ProposalStatus | 'Unknown';
  createdAt: bigint;
  updatedAt: bigint;
}

interface DecodedRedemptionProposal {
  proposalId: bigint;
  vtokenAmount: bigint;
  expectedStablecoinAmount: bigint;
  status: ProposalStatus | 'Unknown';
  createdAt: bigint;
  updatedAt: bigint;
}

function decodeInvestmentProposal(data: Buffer): DecodedInvestmentProposal | null {
  if (data.length < INV_OFF.proposalId + 8) return null;
  return {
    proposalId: data.readBigUInt64LE(INV_OFF.proposalId),
    stablecoinAmount: data.readBigUInt64LE(INV_OFF.stablecoinAmount),
    status: decodeStatus(data.readUInt8(INV_OFF.status)),
    createdAt: data.readBigInt64LE(INV_OFF.createdAt),
    updatedAt: data.readBigInt64LE(INV_OFF.updatedAt),
  };
}

function decodeRedemptionProposal(data: Buffer): DecodedRedemptionProposal | null {
  if (data.length < RED_OFF.proposalId + 8) return null;
  return {
    proposalId: data.readBigUInt64LE(RED_OFF.proposalId),
    vtokenAmount: data.readBigUInt64LE(RED_OFF.vtokenAmount),
    expectedStablecoinAmount: data.readBigUInt64LE(RED_OFF.expectedStablecoinAmount),
    status: decodeStatus(data.readUInt8(RED_OFF.status)),
    createdAt: data.readBigInt64LE(RED_OFF.createdAt),
    updatedAt: data.readBigInt64LE(RED_OFF.updatedAt),
  };
}

/**
 * Returns the investor's deposit + redemption proposals from chain,
 * mapped to PortfolioTransaction shape. Empty list is a valid
 * answer (investor never deposited). Returns `null` on RPC error so
 * callers can fall back to the indexer or mocks.
 *
 * One `getProgramAccounts` call covers both proposal types because
 * the investor pubkey lives at the same offset on each — cheap on a
 * localnet, indexes-friendly on devnet/mainnet given the memcmp.
 */
export async function fetchInvestorProposalsFromChain(investor: string, limit = 50): Promise<PortfolioTransaction[] | null> {
  let investorKey: PublicKey;
  try {
    investorKey = new PublicKey(investor);
  } catch {
    return null;
  }

  let conn: ReturnType<typeof getConnection>;
  let programId: PublicKey;
  let expectedVault: PublicKey;
  try {
    conn = getConnection();
    programId = getVaultProgramId();
    expectedVault = deriveVaultPda(getVaultId(), programId);
  } catch {
    return null;
  }

  // `memcmp.bytes` is a base58 string. For a 32-byte pubkey that's
  // identical to `toBase58()`, so we sidestep pulling in bs58 just
  // for one call.
  let accounts;
  try {
    accounts = await conn.getProgramAccounts(programId, {
      commitment: 'confirmed',
      filters: [
        {
          memcmp: {
            offset: INVESTOR_OFFSET_COMMON,
            bytes: investorKey.toBase58(),
          },
        },
      ],
    });
  } catch {
    return null;
  }

  const rows: PortfolioTransaction[] = [];
  for (const { pubkey, account } of accounts) {
    const data = account.data;
    // Belt-and-braces: confirm the account belongs to OUR vault. The
    // investor memcmp alone could theoretically match an account
    // type we don't decode (or a different vault's proposal if the
    // program is reused on the same cluster).
    if (data.length < INV_OFF.investor + 32) continue;
    if (!bufferEqualsBytes(data, expectedVault.toBuffer(), INV_OFF.vault)) continue;

    if (bufferEqualsBytes(data, INVESTMENT_PROPOSAL_DISC, 0)) {
      const p = decodeInvestmentProposal(data);
      if (!p) continue;
      // Date the deposit by when the investor made it. `updatedAt` moves
      // with every internal step (settlement, off-ramp, mint), and this
      // row wins the merge in api.portfolio-history, so using it would
      // overwrite the deposit date the investor sees.
      const ts = tsFromUnix(p.createdAt !== 0n ? p.createdAt : p.updatedAt);
      // id uses on-chain proposal_id so chain + indexer rows can
      // be deduped in api.portfolio-history (indexer surfaces
      // settle-closed proposals the chain reader can no longer see).
      rows.push({
        id: `deposit-${p.proposalId}`,
        type: 'deposit',
        amount: Number(p.stablecoinAmount) / ATOMIC,
        date: ts,
        timestamp: ts,
        status: statusToPortfolio(p.status),
      });
    } else if (bufferEqualsBytes(data, REDEMPTION_PROPOSAL_DISC, 0)) {
      const p = decodeRedemptionProposal(data);
      if (!p) continue;
      // Date the redemption by when the investor requested it, as for
      // deposits above: `updatedAt` moves with batch and settlement steps.
      const ts = tsFromUnix(p.createdAt !== 0n ? p.createdAt : p.updatedAt);
      rows.push({
        id: `redeem-${p.proposalId}`,
        type: 'redeem',
        amount: Number(p.expectedStablecoinAmount) / ATOMIC,
        vtokenAmount: Number(p.vtokenAmount) / ATOMIC,
        date: ts,
        timestamp: ts,
        status: statusToPortfolio(p.status),
      });
    }
    // else: unknown account type the memcmp happened to match — skip.
  }

  rows.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  return rows.slice(0, limit);
}
