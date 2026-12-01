import { beforeAll, describe, expect, it } from 'vitest';
import { mintTo, TOKEN_PROGRAM_ID } from '../helpers/token-shim';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import BN from 'bn.js';
import {
  assertError,
  computeRedemptionGrossStablecoin,
  createRedemptionProposal,
  getPriceOracleAccounts,
  getTestContext,
  nextRedemptionId,
  type TestContext,
} from './setup';

/**
 * Batch redemption settlement via a priced snapshot: create → add → seal →
 * setTotals → settleFromSnapshot (per proposal) → finalize.
 *
 * Covers HAL-13 / FIND-007: `settle_from_snapshot` must reduce
 * `vtoken_to_redeem` by the actual amount burned in each settlement, and
 * `finalize_redemption_snapshot` must not subtract the expected total again —
 * otherwise vault accounting drifts when a snapshot settles more or fewer
 * vTokens than expected.
 */
describe('redemption batch snapshot settlement', () => {
  let ctx: TestContext;

  const redemptionSnapshotPda = (snapshotId: BN): PublicKey =>
    PublicKey.findProgramAddressSync(
      [Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
      ctx.program.programId
    )[0];

  beforeAll(async () => {
    ctx = await getTestContext();
    // Fund the vault's stablecoin so settlement payouts and exit fees can be paid.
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

  it('reduces vtokenToRedeem per settlement and leaves finalize accounting-neutral', async () => {
    const proposalCount = 2;
    const vtokenPerProposal = new BN(100_000_000); // 100 vTokens each
    const totalVtokens = vtokenPerProposal.muln(proposalCount);

    // getTestContext() is a shared singleton, so baseline from the live value.
    const redeemStart = (await ctx.program.account.vault.fetch(ctx.vaultPda)).vtokenToRedeem;

    // Each proposal locks its vTokens in escrow and adds to vtoken_to_redeem.
    const proposals: PublicKey[] = [];
    for (let i = 0; i < proposalCount; i++) {
      const { redemptionPda } = await createRedemptionProposal(ctx, nextRedemptionId(ctx), vtokenPerProposal);
      proposals.push(redemptionPda);
    }

    let expectedRedeem = redeemStart.add(totalVtokens);
    expect((await ctx.program.account.vault.fetch(ctx.vaultPda)).vtokenToRedeem.toString()).toBe(expectedRedeem.toString());

    // --- snapshot: create → add → seal → set totals ---
    const snapshotId = new BN(Date.now());
    const snapshot = redemptionSnapshotPda(snapshotId);

    await ctx.program.methods
      .createRedemptionSnapshot(snapshotId)
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .addToRedemptionSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .remainingAccounts(proposals.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .sealSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    // setTotals is the only step that reads the price oracle.
    await ctx.program.methods
      .setRedemptionSnapshotTotals(await computeRedemptionGrossStablecoin(ctx, totalVtokens))
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    const sealed = await ctx.program.account.redemptionSnapshot.fetch(snapshot);
    expect(sealed.sealed).toBe(true);
    expect(sealed.priced).toBe(true);
    expect(sealed.totalVtokens.toString()).toBe(totalVtokens.toString());
    expect(sealed.proposalCount).toBe(proposalCount);

    // --- settle each proposal: vtoken_to_redeem drops by the actual burn ---
    for (const proposal of proposals) {
      await ctx.program.methods
        .settleFromSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot,
          proposal,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenVault: ctx.vtokenVault,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      // The proposal PDA is closed by settlement.
      expect(await ctx.program.account.redemptionProposal.fetchNullable(proposal)).toBeNull();

      expectedRedeem = expectedRedeem.sub(vtokenPerProposal);
      expect((await ctx.program.account.vault.fetch(ctx.vaultPda)).vtokenToRedeem.toString()).toBe(expectedRedeem.toString());
    }

    // --- finalize: closes the snapshot without touching vtoken_to_redeem ---
    await ctx.program.methods
      .finalizeRedemptionSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    expect(await ctx.program.account.redemptionSnapshot.fetchNullable(snapshot)).toBeNull();
    // Net effect of the whole batch: back to the baseline (not double-subtracted).
    expect((await ctx.program.account.vault.fetch(ctx.vaultPda)).vtokenToRedeem.toString()).toBe(redeemStart.toString());
  });

  it('rejects settling a proposal that is not part of the snapshot', async () => {
    // Seal a snapshot around one proposal, then try to settle a different one
    // against it. Membership is enforced by `proposal.snapshot_id`, which also
    // keeps `settled_vtokens` from ever exceeding the sealed `total_vtokens`.
    const memberVtokens = new BN(100_000_000);
    const outsiderVtokens = new BN(300_000_000);

    const { redemptionPda: member } = await createRedemptionProposal(ctx, nextRedemptionId(ctx), memberVtokens);
    const { redemptionPda: outsider } = await createRedemptionProposal(ctx, nextRedemptionId(ctx), outsiderVtokens);

    const snapshotId = new BN(Date.now());
    const snapshot = redemptionSnapshotPda(snapshotId);

    await ctx.program.methods
      .createRedemptionSnapshot(snapshotId)
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    // Only the member is added, so the sealed total covers just its vTokens.
    await ctx.program.methods
      .addToRedemptionSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .remainingAccounts([{ pubkey: member, isWritable: true, isSigner: false }])
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .sealSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .setRedemptionSnapshotTotals(await computeRedemptionGrossStablecoin(ctx, memberVtokens))
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    await assertError(
      ctx.program.methods
        .settleFromSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot,
          proposal: outsider,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenVault: ctx.vtokenVault,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc(),
      'ProposalNotInSnapshot'
    );
  });
});
