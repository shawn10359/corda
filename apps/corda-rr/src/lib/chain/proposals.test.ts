import { Keypair } from '@solana/web3.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getProgramAccounts = vi.fn();
const programId = Keypair.generate().publicKey;
const vault = Keypair.generate().publicKey;

vi.mock('@/lib/chain/connection', () => ({
  getConnection: () => ({ getProgramAccounts }),
}));
vi.mock('@/lib/chain/program-ids', () => ({
  getVaultProgramId: () => programId,
  getVaultId: () => 1n,
}));
vi.mock('@/lib/chain/pdas', () => ({
  deriveVaultPda: () => vault,
}));

import { INVESTMENT_PROPOSAL_DISC, INV_OFF, REDEMPTION_PROPOSAL_DISC, RED_OFF, fetchInvestorProposalsFromChain } from '@/lib/chain/proposals';

const investor = Keypair.generate().publicKey;

function investmentProposal({ createdAt, updatedAt, status }: { createdAt: bigint; updatedAt: bigint; status: number }): Buffer {
  const data = Buffer.alloc(INV_OFF.proposalId + 8 + 8);
  Buffer.from(INVESTMENT_PROPOSAL_DISC).copy(data, 0);
  vault.toBuffer().copy(data, INV_OFF.vault);
  investor.toBuffer().copy(data, INV_OFF.investor);
  data.writeBigUInt64LE(250_000_000n, INV_OFF.stablecoinAmount);
  data.writeBigInt64LE(createdAt, INV_OFF.createdAt);
  data.writeBigInt64LE(updatedAt, INV_OFF.updatedAt);
  data.writeUInt8(status, INV_OFF.status);
  data.writeBigUInt64LE(7n, INV_OFF.proposalId);
  return data;
}

function redemptionProposal({ createdAt, updatedAt }: { createdAt: bigint; updatedAt: bigint }): Buffer {
  const data = Buffer.alloc(RED_OFF.proposalId + 8 + 8);
  Buffer.from(REDEMPTION_PROPOSAL_DISC).copy(data, 0);
  vault.toBuffer().copy(data, RED_OFF.vault);
  investor.toBuffer().copy(data, RED_OFF.investor);
  data.writeBigUInt64LE(1_000_000_000n, RED_OFF.vtokenAmount);
  data.writeBigUInt64LE(1_033_800_000n, RED_OFF.expectedStablecoinAmount);
  data.writeBigInt64LE(createdAt, RED_OFF.createdAt);
  data.writeBigInt64LE(updatedAt, RED_OFF.updatedAt);
  data.writeUInt8(0, RED_OFF.status);
  data.writeBigUInt64LE(9n, RED_OFF.proposalId);
  return data;
}

describe('fetchInvestorProposalsFromChain', () => {
  beforeEach(() => getProgramAccounts.mockReset());

  it('dates a deposit by when it was made, not by later internal steps', async () => {
    const depositedAt = Date.parse('2026-10-31T17:34:38Z') / 1000;
    const mintedAt = Date.parse('2026-11-04T11:51:00Z') / 1000;
    getProgramAccounts.mockResolvedValue([
      {
        pubkey: Keypair.generate().publicKey,
        account: {
          data: investmentProposal({
            createdAt: BigInt(depositedAt),
            updatedAt: BigInt(mintedAt),
            status: 1, // Accepted
          }),
        },
      },
    ]);

    const rows = await fetchInvestorProposalsFromChain(investor.toBase58());

    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({
      id: 'deposit-7',
      type: 'deposit',
      timestamp: '2026-10-31T17:34:38.000Z',
      date: '2026-10-31T17:34:38.000Z',
    });
  });

  it('falls back to updatedAt when createdAt is unset', async () => {
    const updatedAt = Date.parse('2026-11-01T09:00:00Z') / 1000;
    getProgramAccounts.mockResolvedValue([
      {
        pubkey: Keypair.generate().publicKey,
        account: {
          data: investmentProposal({
            createdAt: 0n,
            updatedAt: BigInt(updatedAt),
            status: 0,
          }),
        },
      },
    ]);

    const rows = await fetchInvestorProposalsFromChain(investor.toBase58());

    expect(rows![0].timestamp).toBe('2026-11-01T09:00:00.000Z');
  });

  it('dates a redemption by when it was requested, not by later batch steps', async () => {
    const requestedAt = Date.parse('2026-11-22T10:22:05Z') / 1000;
    const batchedAt = Date.parse('2026-11-22T11:00:00Z') / 1000;
    getProgramAccounts.mockResolvedValue([
      {
        pubkey: Keypair.generate().publicKey,
        account: { data: redemptionProposal({ createdAt: BigInt(requestedAt), updatedAt: BigInt(batchedAt) }) },
      },
    ]);

    const rows = await fetchInvestorProposalsFromChain(investor.toBase58());

    expect(rows![0]).toMatchObject({ id: 'redeem-9', type: 'redeem', timestamp: '2026-11-22T10:22:05.000Z' });
  });
});
