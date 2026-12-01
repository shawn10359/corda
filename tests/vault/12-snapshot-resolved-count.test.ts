import { describe, expect, it, beforeAll } from 'vitest';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, mintTo } from '../helpers/token-shim';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  nextProposalId,
  createProposal,
  createRedemptionProposal,
  getPriceOracleAccounts,
  updateVtokenPrice,
  updateStablecoinPrice,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

/**
 * HAL-14 (resolved_count design): a snapshot can only be discarded once every
 * registered member has reached a terminal state. `resolved_count` is bumped by
 * every terminal path (batch settle, per-proposal settle, full match); `discard`
 * requires `resolved_count == proposal_count`. This makes the "freshly sealed
 * snapshot discarded instead of settled" case impossible rather than merely
 * non-stranding — and closes the match/settle dodge where a member could go
 * terminal without its snapshot ever knowing.
 *
 * Once a proposal is added to a snapshot it can no longer be cancelled/rejected
 * out of the batch (off-chain activity may already be in flight); the only exits
 * are settle and match. See the refusal cases below.
 */
describe('snapshot discard requires all members resolved (resolved_count)', () => {
  let ctx: TestContext;
  let seq = 0;
  const nextSnapshotId = () => new BN(Date.now() + seq++);

  const depositSnapshotPda = (id: BN) =>
    PublicKey.findProgramAddressSync([Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), id.toArrayLike(Buffer, 'le', 8)], ctx.program.programId)[0];
  const redemptionSnapshotPda = (id: BN) =>
    PublicKey.findProgramAddressSync([Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), id.toArrayLike(Buffer, 'le', 8)], ctx.program.programId)[0];

  beforeAll(async () => {
    ctx = await getTestContext();
    // Pin prices to $1 so the batch/match math stays inside the tolerance band.
    await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    await updateStablecoinPrice(ctx, new BN(PRICE_PRECISION));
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

  const auth = () => ({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey });
  const sign = () => [ctx.authorityKeypair];

  const discardDeposit = (snapshot: PublicKey) =>
    ctx.program.methods
      .discardDepositSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .signers(sign())
      .rpc();
  const discardRedemption = (snapshot: PublicKey) =>
    ctx.program.methods
      .discardRedemptionSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .signers(sign())
      .rpc();

  /** create → add member → seal → set totals; returns the deposit snapshot PDA. */
  async function buildDepositSnapshot(member: PublicKey, totalVtokensToMint: BN): Promise<PublicKey> {
    const id = nextSnapshotId();
    const snapshot = depositSnapshotPda(id);
    await ctx.program.methods
      .createDepositSnapshot(id)
      .accountsPartial({ ...auth(), snapshot, systemProgram: SystemProgram.programId })
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .addToDepositSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .remainingAccounts([{ pubkey: member, isSigner: false, isWritable: true }])
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .sealDepositSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .setDepositSnapshotTotals(totalVtokensToMint)
      .accountsPartial({ ...auth(), snapshot })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers(sign())
      .rpc();
    return snapshot;
  }

  async function buildRedemptionSnapshot(member: PublicKey, totalGross: BN): Promise<PublicKey> {
    const id = nextSnapshotId();
    const snapshot = redemptionSnapshotPda(id);
    await ctx.program.methods
      .createRedemptionSnapshot(id)
      .accountsPartial({ ...auth(), snapshot, systemProgram: SystemProgram.programId })
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .addToRedemptionSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .remainingAccounts([{ pubkey: member, isSigner: false, isWritable: true }])
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .sealSnapshot()
      .accountsPartial({ ...auth(), snapshot })
      .signers(sign())
      .rpc();
    await ctx.program.methods
      .setRedemptionSnapshotTotals(totalGross)
      .accountsPartial({ ...auth(), snapshot })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers(sign())
      .rpc();
    return snapshot;
  }

  it('deposit: blocks discard of a sealed member, allows it after the member is matched', async () => {
    // A deposit member, sealed + priced but still Pending.
    const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), new BN(100_000_000));
    const snapshot = await buildDepositSnapshot(depositPda, new BN(98_000_000));

    let s = await ctx.program.account.depositSnapshot.fetch(snapshot);
    expect(s.proposalCount).toBe(1);
    expect(s.resolvedCount).toBe(0);

    // Reviewer's scenario: discarding it now would strand a live batch — blocked.
    await assertError(discardDeposit(snapshot), 'SnapshotNotFullyResolved');

    // Resolve the member the audit-artifact way: fully match it against a
    // redemption. Full netting drives the deposit terminal (Settled) and bumps
    // the snapshot's resolved_count — the exact path that used to dodge the count.
    const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, nextProposalId(ctx), new BN(100_000_000));
    await ctx.program.methods
      .offsetDepositRedemption(new BN(100_000_000))
      .accountsPartial({
        vault: ctx.vaultPda,
        depositProposal: depositPda,
        redemptionProposal: redemptionPda,
        authority: ctx.authorityKeypair.publicKey,
        depositor: ctx.investorKeypair.publicKey,
        redeemer: ctx.investorKeypair.publicKey,
        depositorVtoken: investorVtokenAccount,
        redeemerStablecoin: ctx.investorStablecoin,
        feeRecipient: ctx.feeRecipient,
        stablecoinVault: ctx.stablecoinVault,
        vtokenVault: ctx.vtokenVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        depositSnapshot: snapshot,
        redemptionSnapshot: null,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    s = await ctx.program.account.depositSnapshot.fetch(snapshot);
    expect(s.resolvedCount).toBe(1); // member counted via the match path
    expect(s.settledCount).toBe(0); // never batch-settled — finalize would NOT apply

    // Now every member is terminal, so the audit snapshot can be discarded.
    await discardDeposit(snapshot);
    expect(await ctx.program.account.depositSnapshot.fetchNullable(snapshot)).toBeNull();
  });

  it('redemption: blocks discard of a sealed member, allows it after the member is matched', async () => {
    const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, nextProposalId(ctx), new BN(100_000_000));
    const snapshot = await buildRedemptionSnapshot(redemptionPda, new BN(100_000_000));

    let s = await ctx.program.account.redemptionSnapshot.fetch(snapshot);
    expect(s.proposalCount).toBe(1);
    expect(s.resolvedCount).toBe(0);

    await assertError(discardRedemption(snapshot), 'SnapshotNotFullyResolved');

    // Fully offset the redemption member against a deposit — redemption_fully_offset
    // closes the proposal PDA and bumps the redemption snapshot's resolved_count.
    const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), new BN(200_000_000));
    await ctx.program.methods
      .offsetDepositRedemption(new BN(100_000_000))
      .accountsPartial({
        vault: ctx.vaultPda,
        depositProposal: depositPda,
        redemptionProposal: redemptionPda,
        authority: ctx.authorityKeypair.publicKey,
        depositor: ctx.investorKeypair.publicKey,
        redeemer: ctx.investorKeypair.publicKey,
        depositorVtoken: investorVtokenAccount,
        redeemerStablecoin: ctx.investorStablecoin,
        feeRecipient: ctx.feeRecipient,
        stablecoinVault: ctx.stablecoinVault,
        vtokenVault: ctx.vtokenVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        depositSnapshot: null,
        redemptionSnapshot: snapshot,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();

    expect(await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda)).toBeNull();
    s = await ctx.program.account.redemptionSnapshot.fetch(snapshot);
    expect(s.resolvedCount).toBe(1);

    await discardRedemption(snapshot);
    expect(await ctx.program.account.redemptionSnapshot.fetchNullable(snapshot)).toBeNull();
  });

  const cancelRedemption = (proposal: PublicKey, investorVtoken: PublicKey) =>
    ctx.program.methods
      .cancelRedemptionProposal()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        proposal,
        investor: ctx.investorKeypair.publicKey,
        investorVtoken,
        vtokenVault: ctx.vtokenVault,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

  const rejectInvestment = (proposal: PublicKey) =>
    ctx.program.methods
      .rejectInvestment()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        proposal,
        investor: ctx.investorKeypair.publicKey,
        investorStablecoin: ctx.investorStablecoin,
        stablecoinVault: ctx.stablecoinVault,
        stablecoinMint: ctx.stablecoinMint,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

  it('redemption: refuses to cancel a member once it is added to a snapshot', async () => {
    const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, nextProposalId(ctx), new BN(100_000_000));
    await buildRedemptionSnapshot(redemptionPda, new BN(100_000_000));

    await assertError(cancelRedemption(redemptionPda, investorVtokenAccount), 'CannotCancelBatchedRedemption');

    // Clean refusal: the proposal is untouched (not closed, vTokens still escrowed).
    expect(await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda)).not.toBeNull();
  });

  it('deposit: refuses to reject a member once it is added to a snapshot', async () => {
    const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), new BN(100_000_000));
    await buildDepositSnapshot(depositPda, new BN(98_000_000));

    await assertError(rejectInvestment(depositPda), 'CannotRejectBatchedInvestment');

    const p = await ctx.program.account.investmentProposal.fetchNullable(depositPda);
    expect(p).not.toBeNull();
    expect(p!.status).toEqual({ pending: {} }); // not flipped to Rejected
  });

  it('redemption: still cancels a proposal that was never added to a snapshot', async () => {
    const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, nextProposalId(ctx), new BN(100_000_000));

    await cancelRedemption(redemptionPda, investorVtokenAccount);

    expect(await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda)).toBeNull();
  });

  it('empty snapshot (no members) is still discardable — 0 == 0', async () => {
    const id = nextSnapshotId();
    const snapshot = depositSnapshotPda(id);
    await ctx.program.methods
      .createDepositSnapshot(id)
      .accountsPartial({ ...auth(), snapshot, systemProgram: SystemProgram.programId })
      .signers(sign())
      .rpc();
    await discardDeposit(snapshot);
    expect(await ctx.program.account.depositSnapshot.fetchNullable(snapshot)).toBeNull();
  });
});
