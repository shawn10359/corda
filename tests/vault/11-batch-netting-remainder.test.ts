import { describe, expect, it, beforeAll } from 'vitest';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAccount, mintTo } from '../helpers/token-shim';
import BN from 'bn.js';
import {
  getTestContext,
  nextProposalId,
  createProposal,
  createRedemptionProposal,
  getPriceOracleAccounts,
  getVtokenPrice,
  updateVtokenPrice,
  updateStablecoinPrice,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

/**
 * FIND-008: batch snapshot settlement must only settle the un-netted remainder
 * of a proposal that was partially crossed via offset_deposit_redemption after
 * being added to the snapshot — not the full original amount.
 */
describe('batch snapshot settlement after partial netting (FIND-008)', () => {
  let ctx: TestContext;
  let snapshotSeq = 0;

  const depositSnapshotPda = (id: BN) =>
    PublicKey.findProgramAddressSync([Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), id.toArrayLike(Buffer, 'le', 8)], ctx.program.programId)[0];

  const redemptionSnapshotPda = (id: BN) =>
    PublicKey.findProgramAddressSync([Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), id.toArrayLike(Buffer, 'le', 8)], ctx.program.programId)[0];

  const nextSnapshotId = () => new BN(Date.now() + snapshotSeq++);

  beforeAll(async () => {
    ctx = await getTestContext();
    // Pin prices to $1 so the implied batch price sits inside the oracle
    // tolerance and settlement math is easy to check by hand.
    await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    await updateStablecoinPrice(ctx, new BN(PRICE_PRECISION));
    // Fund the stablecoin vault for fees + payouts.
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

  it('settle_from_deposit_snapshot mints only the un-netted remainder', async () => {
    const depositStablecoin = new BN(200_000_000); // 200 stablecoin
    const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), depositStablecoin);

    // A redemption proposal to cross the deposit against.
    const { redemptionPda } = await createRedemptionProposal(ctx, nextProposalId(ctx), new BN(150_000_000));

    // --- Build + price the deposit snapshot with just this proposal. ---
    const snapshotId = nextSnapshotId();
    const snapshot = depositSnapshotPda(snapshotId);
    await ctx.program.methods
      .createDepositSnapshot(snapshotId)
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .addToDepositSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts([{ pubkey: depositPda, isSigner: false, isWritable: true }])
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .sealDepositSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .signers([ctx.authorityKeypair])
      .rpc();

    // total_vtokens_to_mint chosen so implied price == $1 (net = 196 after 2% fee).
    const totalVtokensToMint = new BN(196_000_000);
    await ctx.program.methods
      .setDepositSnapshotTotals(totalVtokensToMint)
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    // --- Partially net the deposit AFTER it is in the sealed snapshot. ---
    const matchStablecoin = new BN(50_000_000); // 50 stablecoin of the 200 crossed
    await ctx.program.methods
      .offsetDepositRedemption(matchStablecoin)
      .accountsPartial({
        vault: ctx.vaultPda,
        depositProposal: depositPda,
        redemptionProposal: redemptionPda,
        authority: ctx.authorityKeypair.publicKey,
        depositor: ctx.investorKeypair.publicKey,
        redeemer: ctx.investorKeypair.publicKey,
        depositorVtoken: ctx.investorVtoken,
        redeemerStablecoin: ctx.investorStablecoin,
        feeRecipient: ctx.feeRecipient,
        stablecoinVault: ctx.stablecoinVault,
        vtokenVault: ctx.vtokenVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        // Deposit is a snapshot member, so its snapshot is now mandatory.
        depositSnapshot: snapshot,
        redemptionSnapshot: null,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    const dep = await ctx.program.account.investmentProposal.fetch(depositPda);
    expect(dep.nettedStablecoin.toNumber()).toBe(matchStablecoin.toNumber());
    expect(dep.status).toEqual({ pending: {} });

    // --- Settle from the snapshot; must mint on the remainder only. ---
    const vtBefore = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);

    await ctx.program.methods
      .settleFromDepositSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
        proposal: depositPda,
        investor: ctx.investorKeypair.publicKey,
        investorVtoken: ctx.investorVtoken,
        stablecoinVault: ctx.stablecoinVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        feeRecipient: ctx.feeRecipient,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    const vtAfter = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);
    const minted = Number(vtAfter.amount) - Number(vtBefore.amount);

    // remainder = 150 stablecoin of 200 → 196e6 * 150/200 = 147e6, NOT the full 196e6.
    const remainder = depositStablecoin.sub(matchStablecoin);
    const expectedMint = totalVtokensToMint.mul(remainder).div(depositStablecoin);
    expect(expectedMint.toNumber()).toBe(147_000_000);
    expect(minted).toBe(expectedMint.toNumber());
    expect(minted).toBeLessThan(totalVtokensToMint.toNumber());

    const depAfter = await ctx.program.account.investmentProposal.fetch(depositPda);
    expect(depAfter.status).toEqual({ settled: {} });
  });

  it('settle_from_snapshot burns/pays only the un-matched remainder', async () => {
    const redemptionVtokens = new BN(100_000_000); // 100 vTokens
    const { redemptionPda } = await createRedemptionProposal(ctx, nextProposalId(ctx), redemptionVtokens);

    // A deposit proposal to cross the redemption against.
    const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), new BN(200_000_000));

    // --- Build + price the redemption snapshot with just this proposal. ---
    const snapshotId = nextSnapshotId();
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
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts([{ pubkey: redemptionPda, isSigner: false, isWritable: true }])
      .signers([ctx.authorityKeypair])
      .rpc();

    await ctx.program.methods
      .sealSnapshot()
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .signers([ctx.authorityKeypair])
      .rpc();

    // total_gross chosen so implied price == $1 (100 vTokens → 100 stablecoin gross).
    const totalGross = new BN(100_000_000);
    await ctx.program.methods
      .setRedemptionSnapshotTotals(totalGross)
      .accountsPartial({ vault: ctx.vaultPda, snapshot, authority: ctx.authorityKeypair.publicKey })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    // --- Partially match the redemption AFTER it is in the sealed snapshot. ---
    const price = await getVtokenPrice(ctx);
    const matchStablecoin = new BN(30_000_000); // 30 stablecoin → 30e6 vTokens matched at $1
    const offsetVtokens = matchStablecoin.mul(new BN(PRICE_PRECISION)).div(new BN(price));
    await ctx.program.methods
      .offsetDepositRedemption(matchStablecoin)
      .accountsPartial({
        vault: ctx.vaultPda,
        depositProposal: depositPda,
        redemptionProposal: redemptionPda,
        authority: ctx.authorityKeypair.publicKey,
        depositor: ctx.investorKeypair.publicKey,
        redeemer: ctx.investorKeypair.publicKey,
        depositorVtoken: ctx.investorVtoken,
        redeemerStablecoin: ctx.investorStablecoin,
        feeRecipient: ctx.feeRecipient,
        stablecoinVault: ctx.stablecoinVault,
        vtokenVault: ctx.vtokenVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        // Redemption is a snapshot member, so its snapshot is now mandatory.
        depositSnapshot: null,
        redemptionSnapshot: snapshot,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    const red = await ctx.program.account.redemptionProposal.fetch(redemptionPda);
    expect(red.offsetVtokens.toNumber()).toBe(offsetVtokens.toNumber());
    expect(red.status).toEqual({ pending: {} });

    // --- Settle from the snapshot; must burn/pay the remainder only. ---
    const escrowBefore = await getAccount(ctx.connection, ctx.vtokenVault, undefined, TOKEN_PROGRAM_ID);
    const stablecoinBefore = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);

    await ctx.program.methods
      .settleFromSnapshot()
      .accountsPartial({
        vault: ctx.vaultPda,
        snapshot,
        authority: ctx.authorityKeypair.publicKey,
        proposal: redemptionPda,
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

    const escrowAfter = await getAccount(ctx.connection, ctx.vtokenVault, undefined, TOKEN_PROGRAM_ID);
    const stablecoinAfter = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);

    const burned = Number(escrowBefore.amount) - Number(escrowAfter.amount);
    const paid = Number(stablecoinAfter.amount) - Number(stablecoinBefore.amount);

    const remainderVtokens = redemptionVtokens.sub(offsetVtokens); // 70e6
    // payout = total_payout(98e6) * 70/100 = 68.6e6
    const expectedPayout = new BN(98_000_000).mul(remainderVtokens).div(redemptionVtokens);
    expect(burned).toBe(remainderVtokens.toNumber());
    expect(burned).toBeLessThan(redemptionVtokens.toNumber());
    expect(paid).toBe(expectedPayout.toNumber());

    // Proposal PDA closed on settle.
    const redAfter = await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda);
    expect(redAfter).toBeNull();
  });
});
