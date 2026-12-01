import { describe, expect, it, beforeAll } from 'vitest';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, mintTo } from '../helpers/token-shim';
import BN from 'bn.js';
import { getTestContext, assertError, nextProposalId, createProposal, getPriceOracleAccounts, getVtokenPrice, PRICE_PRECISION } from './setup';
import type { TestContext } from './setup';

// Regression tests for Halborn FIND-002: `settle_from_deposit_snapshot` must
// only settle proposals that were registered in the snapshot being settled
// against, and must never settle more than `proposal_count` of them.
describe('batch deposit snapshot settlement (FIND-002)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
    // Seed the vault so entry-fee transfers during settlement succeed.
    await mintTo(
      ctx.connection,
      ctx.walletKeypair,
      ctx.stablecoinMint,
      ctx.stablecoinVault,
      ctx.stablecoinMintAuthorityKeypair,
      10_000_000_000,
      undefined,
      undefined,
      TOKEN_PROGRAM_ID
    );
  });

  const DEPOSIT_AMOUNT = new BN(200_000_000); // 200 stablecoin

  function depositSnapshotPda(snapshotId: BN): PublicKey {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
      ctx.program.programId
    );
    return pda;
  }

  /** create → add (writable proposals) → seal → set totals; returns snapshot PDA. */
  async function buildPricedSnapshot(snapshotId: BN, proposals: PublicKey[]): Promise<PublicKey> {
    const snapshotPda = depositSnapshotPda(snapshotId);

    await ctx.program.methods
      .createDepositSnapshot(snapshotId)
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot: snapshotPda,
        authority: ctx.authorityKeypair.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .addToDepositSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot: snapshotPda, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts(proposals.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .sealDepositSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot: snapshotPda, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    // Pick a total vToken allocation that lands exactly on the oracle price.
    const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
    const totalStablecoin = DEPOSIT_AMOUNT.muln(proposals.length);
    const entryFee = totalStablecoin.muln(Number(vault.entryFeeBps)).divn(10_000);
    const investorNet = totalStablecoin.sub(entryFee);
    const price = await getVtokenPrice(ctx);
    const totalVtokensToMint = investorNet.mul(new BN(PRICE_PRECISION)).div(new BN(price));

    await ctx.program.methods
      .setDepositSnapshotTotals(totalVtokensToMint)
      .accountsPartial({ vault: ctx.vaultPda, snapshot: snapshotPda, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    return snapshotPda;
  }

  function settle(snapshotPda: PublicKey, proposalPda: PublicKey) {
    return ctx.program.methods
      .settleFromDepositSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot: snapshotPda,
        proposal: proposalPda,
        authority: ctx.authorityKeypair.publicKey,
        investor: ctx.investorKeypair.publicKey,
        investorVtoken: ctx.investorVtoken,
        stablecoinVault: ctx.stablecoinVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        feeRecipient: ctx.feeRecipient,
        tokenProgram: TOKEN_PROGRAM_ID,
      } as any)
      .signers([ctx.authorityKeypair])
      .rpc();
  }

  it('stamps the snapshot id onto proposals it registers', async () => {
    const id = nextProposalId(ctx);
    const { proposalPda } = await createProposal(ctx, id, DEPOSIT_AMOUNT);

    const before = await ctx.program.account.investmentProposal.fetch(proposalPda);
    expect(before.snapshotId).toBeNull();

    const snapshotId = new BN(Date.now());
    await buildPricedSnapshot(snapshotId, [proposalPda]);

    const after = await ctx.program.account.investmentProposal.fetch(proposalPda);
    expect(after.snapshotId?.toString()).toBe(snapshotId.toString());
  });

  it('rejects settling a proposal that was not registered in the snapshot', async () => {
    const idA = nextProposalId(ctx);
    const { proposalPda: proposalA } = await createProposal(ctx, idA, DEPOSIT_AMOUNT);
    const idB = nextProposalId(ctx);
    const { proposalPda: proposalB } = await createProposal(ctx, idB, DEPOSIT_AMOUNT);

    // Only A is registered in the snapshot.
    const snapshotId = new BN(Date.now() + 1);
    const snapshotPda = await buildPricedSnapshot(snapshotId, [proposalA]);

    // Settling the unregistered proposal B must be rejected — before the fix
    // any pending proposal of the vault could be settled against any snapshot.
    await assertError(settle(snapshotPda, proposalB), 'ProposalNotInSnapshot');
  });

  it('refuses to register the same proposal in a second snapshot', async () => {
    const id = nextProposalId(ctx);
    const { proposalPda } = await createProposal(ctx, id, DEPOSIT_AMOUNT);

    const firstId = new BN(Date.now() + 2);
    await buildPricedSnapshot(firstId, [proposalPda]);

    const secondId = new BN(Date.now() + 3);
    const secondPda = depositSnapshotPda(secondId);
    await ctx.program.methods
      .createDepositSnapshot(secondId)
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot: secondPda,
        authority: ctx.authorityKeypair.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await assertError(
      ctx.program.methods
        .addToDepositSnapshot()
        .accountsPartial({ vault: ctx.vaultPda, snapshot: secondPda, authority: ctx.authorityKeypair.publicKey })
        .remainingAccounts([{ pubkey: proposalPda, isWritable: true, isSigner: false }])
        .signers([ctx.authorityKeypair])
        .rpc(),
      'ProposalAlreadyProcessed'
    );
  });

  it('settles every registered proposal and finalizes without DoS', async () => {
    const idA = nextProposalId(ctx);
    const { proposalPda: proposalA } = await createProposal(ctx, idA, DEPOSIT_AMOUNT);
    const idB = nextProposalId(ctx);
    const { proposalPda: proposalB } = await createProposal(ctx, idB, DEPOSIT_AMOUNT);

    const snapshotId = new BN(Date.now() + 4);
    const snapshotPda = await buildPricedSnapshot(snapshotId, [proposalA, proposalB]);

    await settle(snapshotPda, proposalA);
    await settle(snapshotPda, proposalB);

    const snapshot = await ctx.program.account.depositSnapshot.fetch(snapshotPda);
    expect(snapshot.settledCount).toBe(snapshot.proposalCount);
    expect(snapshot.settledCount).toBe(2);

    // finalize requires settled_count == proposal_count; it must succeed.
    await ctx.program.methods
      .finalizeDepositSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot: snapshotPda, authority: ctx.authorityKeypair.publicKey })
      .signers([ctx.authorityKeypair])
      .rpc();

    const closed = await ctx.program.account.depositSnapshot.fetchNullable(snapshotPda);
    expect(closed).toBeNull();
  });
});
