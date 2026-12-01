import { describe, expect, it, beforeAll } from 'vitest';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, getAccount, mintTo } from '../helpers/token-shim';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  nextProposalId,
  createProposal,
  createRedemptionProposal,
  fetchVaultEvent,
  getPriceOracleAccounts,
  getVtokenPrice,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

describe('vault netting (offset_deposit_redemption)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();

    // Seed the vault with enough stablecoin to cover redemption payouts + fees.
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

  /** Run `offset_deposit_redemption` and return the tx signature. */
  async function match(
    depositPda: PublicKey,
    redemptionPda: PublicKey,
    depositor: PublicKey,
    redeemer: PublicKey,
    depositorVtoken: PublicKey,
    redeemerStablecoin: PublicKey,
    stablecoinAmount: BN,
    redemptionSnapshot: PublicKey | null = null
  ) {
    return ctx.program.methods
      .offsetDepositRedemption(stablecoinAmount)
      .accountsPartial({
        vault: ctx.vaultPda,
        depositProposal: depositPda,
        redemptionProposal: redemptionPda,
        authority: ctx.authorityKeypair.publicKey,
        depositor,
        redeemer,
        depositorVtoken,
        redeemerStablecoin,
        feeRecipient: ctx.feeRecipient,
        stablecoinVault: ctx.stablecoinVault,
        vtokenVault: ctx.vtokenVault,
        stablecoinMint: ctx.stablecoinMint,
        vtokenMint: ctx.vtokenMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        depositSnapshot: null,
        redemptionSnapshot,
      })
      .remainingAccounts(getPriceOracleAccounts(ctx))
      .signers([ctx.authorityKeypair])
      .rpc();
  }

  // ============================================================
  // Full-match crossing
  // ============================================================

  describe('offset_deposit_redemption — full match', () => {
    it('fully matches a redemption against a deposit and settles both', async () => {
      const depositId = nextProposalId(ctx);
      const depositStablecoin = new BN(200_000_000); // 200 stablecoin
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, depositStablecoin);

      const redemptionId = nextProposalId(ctx);
      const redemptionVtokens = new BN(100_000_000); // 100 vTokens (~$100 at $1)
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, redemptionVtokens);

      const price = PRICE_PRECISION;
      const matchStablecoin = redemptionVtokens.mul(new BN(price)).div(new BN(PRICE_PRECISION));

      const feeBefore = await getAccount(ctx.connection, ctx.feeRecipient, undefined, TOKEN_PROGRAM_ID);
      const investorVtBefore = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const investorStablecoinBefore = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);

      await match(
        depositPda,
        redemptionPda,
        ctx.investorKeypair.publicKey,
        ctx.investorKeypair.publicKey,
        investorVtokenAccount,
        ctx.investorStablecoin,
        matchStablecoin
      );

      // Redemption fully matched → PDA closed.
      const red = await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda);
      expect(red).toBeNull();

      // Deposit gained netted_stablecoin, status stays Pending (not fully netted yet).
      const dep = await ctx.program.account.investmentProposal.fetch(depositPda);
      expect(dep.nettedStablecoin.toNumber()).toBe(matchStablecoin.toNumber());
      expect(dep.status).toEqual({ pending: {} });

      // Depositor received vT worth (matchStablecoin - entry_fee).
      const entryFee = matchStablecoin.muln(200).divn(10_000);
      const expectedDepositorVtGain = matchStablecoin.sub(entryFee);
      const investorVtAfter = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      expect(Number(investorVtAfter.amount) - Number(investorVtBefore.amount)).toBe(expectedDepositorVtGain.toNumber());

      // Redeemer received (matchStablecoin - exit_fee) stablecoin.
      const exitFee = matchStablecoin.muln(200).divn(10_000);
      const expectedRedeemerStablecoinGain = matchStablecoin.sub(exitFee);
      const investorStablecoinAfter = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      expect(Number(investorStablecoinAfter.amount) - Number(investorStablecoinBefore.amount)).toBe(expectedRedeemerStablecoinGain.toNumber());

      // Fee recipient got entry_fee + exit_fee.
      const feeAfter = await getAccount(ctx.connection, ctx.feeRecipient, undefined, TOKEN_PROGRAM_ID);
      expect(Number(feeAfter.amount) - Number(feeBefore.amount)).toBe(entryFee.add(exitFee).toNumber());
    });
  });

  // ============================================================
  // Partial match and multiple calls against the same proposals
  // ============================================================

  describe('offset_deposit_redemption — partial matches', () => {
    it('supports multiple partial matches against the same pair', async () => {
      const depositId = nextProposalId(ctx);
      const depositStablecoin = new BN(300_000_000);
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, depositStablecoin);

      const redemptionId = nextProposalId(ctx);
      const redemptionVtokens = new BN(120_000_000);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, redemptionVtokens);

      const a = new BN(40_000_000);
      const b = new BN(30_000_000);

      await match(depositPda, redemptionPda, ctx.investorKeypair.publicKey, ctx.investorKeypair.publicKey, investorVtokenAccount, ctx.investorStablecoin, a);
      await match(depositPda, redemptionPda, ctx.investorKeypair.publicKey, ctx.investorKeypair.publicKey, investorVtokenAccount, ctx.investorStablecoin, b);

      const dep = await ctx.program.account.investmentProposal.fetch(depositPda);
      expect(dep.nettedStablecoin.toNumber()).toBe(a.add(b).toNumber());
      expect(dep.status).toEqual({ pending: {} });

      const red = await ctx.program.account.redemptionProposal.fetch(redemptionPda);
      expect(red.offsetVtokens.toNumber()).toBe(a.add(b).toNumber());
      expect(red.status).toEqual({ pending: {} });
    });

    it("rejects a match amount exceeding the deposit's remaining capacity", async () => {
      const depositId = nextProposalId(ctx);
      const depositStablecoin = new BN(100_000_000);
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, depositStablecoin);

      const redemptionId = nextProposalId(ctx);
      const redemptionVtokens = new BN(200_000_000);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, redemptionVtokens);

      await assertError(
        match(
          depositPda,
          redemptionPda,
          ctx.investorKeypair.publicKey,
          ctx.investorKeypair.publicKey,
          investorVtokenAccount,
          ctx.investorStablecoin,
          depositStablecoin.add(new BN(1))
        ),
        'NetAmountExceedsRemaining'
      );
    });

    it('rejects a zero match amount', async () => {
      const depositId = nextProposalId(ctx);
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, new BN(100_000_000));

      const redemptionId = nextProposalId(ctx);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, new BN(100_000_000));

      await assertError(
        match(
          depositPda,
          redemptionPda,
          ctx.investorKeypair.publicKey,
          ctx.investorKeypair.publicKey,
          investorVtokenAccount,
          ctx.investorStablecoin,
          new BN(0)
        ),
        'MathOverflow'
      );
    });
  });

  // ============================================================
  // Reject after netting is blocked
  // ============================================================

  describe('reject after matching', () => {
    it('cannot reject a partially matched proposal', async () => {
      const depositId = nextProposalId(ctx);
      const depositStablecoin = new BN(200_000_000);
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, depositStablecoin);

      const redemptionId = nextProposalId(ctx);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, new BN(50_000_000));

      await match(
        depositPda,
        redemptionPda,
        ctx.investorKeypair.publicKey,
        ctx.investorKeypair.publicKey,
        investorVtokenAccount,
        ctx.investorStablecoin,
        new BN(40_000_000)
      );

      await assertError(
        ctx.program.methods
          .rejectInvestment()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: depositPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: ctx.investorStablecoin,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'CannotRejectNettedProposal'
      );
    });
  });

  // ============================================================
  // settle_redemption handles the unmatched remainder
  // ============================================================

  describe('settle_redemption remainder', () => {
    it('only burns/pays the un-matched vTokens after a partial match', async () => {
      const depositId = nextProposalId(ctx);
      const depositStablecoin = new BN(500_000_000);
      const { proposalPda: depositPda } = await createProposal(ctx, depositId, depositStablecoin);

      const redemptionId = nextProposalId(ctx);
      const redemptionVtokens = new BN(100_000_000);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, redemptionId, redemptionVtokens);

      const partialMatch = new BN(30_000_000);
      await match(
        depositPda,
        redemptionPda,
        ctx.investorKeypair.publicKey,
        ctx.investorKeypair.publicKey,
        investorVtokenAccount,
        ctx.investorStablecoin,
        partialMatch
      );

      const escrowBefore = await getAccount(ctx.connection, ctx.vtokenVault, undefined, TOKEN_PROGRAM_ID);

      // Settle remainder via settle_redemption. Match burned
      // `partialMatch / price` vtokens; remaining = redemptionVtokens - that.
      const price = await getVtokenPrice(ctx);
      const offsetVtokens = partialMatch.mul(new BN(PRICE_PRECISION)).div(new BN(price));
      const remainingVtokens = redemptionVtokens.sub(offsetVtokens);
      const grossStablecoin = remainingVtokens.mul(new BN(price)).div(new BN(PRICE_PRECISION));
      await ctx.program.methods
        .settleRedemption(grossStablecoin)
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenVault: ctx.vtokenVault,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          redemptionSnapshot: null,
        })
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.authorityKeypair])
        .rpc();

      // Settle closes the redemption PDA.
      const red = await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda);
      expect(red).toBeNull();

      // Escrow burn = vtoken_amount - offset_vtokens
      const expectedBurn = redemptionVtokens.sub(partialMatch);
      const escrowAfter = await getAccount(ctx.connection, ctx.vtokenVault, undefined, TOKEN_PROGRAM_ID);
      expect(Number(escrowBefore.amount) - Number(escrowAfter.amount)).toBe(expectedBurn.toNumber());
    });
  });

  // ============================================================
  // Audit-only snapshot close
  // ============================================================

  describe('discard snapshots', () => {
    it('discard_redemption_snapshot closes a sealed snapshot PDA', async () => {
      const snapshotId = new BN(Date.now());
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );

      await ctx.program.methods
        .createRedemptionSnapshot(snapshotId)
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      // PDA should exist.
      const before = await ctx.program.account.redemptionSnapshot.fetchNullable(snapshotPda);
      expect(before).not.toBeNull();

      const signature = await ctx.program.methods
        .discardRedemptionSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      // PDA should be closed (rent returned to authority).
      const after = await ctx.program.account.redemptionSnapshot.fetchNullable(snapshotPda);
      expect(after).toBeNull();

      const event = await fetchVaultEvent(ctx, signature, 'redemptionSnapshotDiscarded');
      expect(event.vault.toBase58()).toBe(ctx.vaultPda.toBase58());
      expect(event.snapshotId.toString()).toBe(snapshotId.toString());
      expect(event.totalVtokens.toNumber()).toBe(0);
      expect(event.proposalCount.toNumber()).toBe(0);
      expect(event.resolvedCount.toNumber()).toBe(0);
    });

    it('discard_deposit_snapshot closes a sealed snapshot PDA', async () => {
      const snapshotId = new BN(Date.now() + 1);
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );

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

      const before = await ctx.program.account.depositSnapshot.fetchNullable(snapshotPda);
      expect(before).not.toBeNull();

      const signature = await ctx.program.methods
        .discardDepositSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const after = await ctx.program.account.depositSnapshot.fetchNullable(snapshotPda);
      expect(after).toBeNull();

      const event = await fetchVaultEvent(ctx, signature, 'depositSnapshotDiscarded');
      expect(event.vault.toBase58()).toBe(ctx.vaultPda.toBase58());
      expect(event.snapshotId.toString()).toBe(snapshotId.toString());
      expect(event.totalStablecoin.toNumber()).toBe(0);
      expect(event.proposalCount.toNumber()).toBe(0);
      expect(event.resolvedCount.toNumber()).toBe(0);
    });

    // A discarded snapshot is the one lifecycle end that leaves no on-chain
    // trace, so the event has to carry the batch totals an indexer would
    // otherwise lose when the PDA closes.
    it('discard_redemption_snapshot reports the totals of a snapshot resolved by netting', async () => {
      const snapshotId = new BN(Date.now() + 2);
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );

      const redemptionVtokens = new BN(40_000_000);
      const { redemptionPda, investorVtokenAccount } = await createRedemptionProposal(ctx, nextProposalId(ctx), redemptionVtokens);

      await ctx.program.methods
        .createRedemptionSnapshot(snapshotId)
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      await ctx.program.methods
        .addToRedemptionSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .remainingAccounts([{ pubkey: redemptionPda, isWritable: true, isSigner: false }])
        .signers([ctx.authorityKeypair])
        .rpc();

      // Netting the member out fully is what bumps resolved_count, which the
      // discard constraint requires.
      const matchStablecoin = redemptionVtokens.mul(new BN(PRICE_PRECISION)).div(new BN(PRICE_PRECISION));
      const { proposalPda: depositPda } = await createProposal(ctx, nextProposalId(ctx), matchStablecoin);
      await match(
        depositPda,
        redemptionPda,
        ctx.investorKeypair.publicKey,
        ctx.investorKeypair.publicKey,
        investorVtokenAccount,
        ctx.investorStablecoin,
        matchStablecoin,
        snapshotPda
      );

      const signature = await ctx.program.methods
        .discardRedemptionSnapshot()
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const event = await fetchVaultEvent(ctx, signature, 'redemptionSnapshotDiscarded');
      expect(event.snapshotId.toString()).toBe(snapshotId.toString());
      expect(event.totalVtokens.toString()).toBe(redemptionVtokens.toString());
      expect(event.proposalCount.toNumber()).toBe(1);
      expect(event.resolvedCount.toNumber()).toBe(1);
    });
  });

  // ============================================================
  // HAL-05 / FIND-001 — snapshot adds must reject accounts that
  // aren't owned by the vault program, before trusting their bytes
  // as a proposal (guards against an authority injecting a crafted
  // account to inflate snapshot totals).
  // ============================================================

  describe('snapshot add program-ownership check (HAL-05 / FIND-001)', () => {
    it('add_to_deposit_snapshot rejects a remaining account not owned by the vault program', async () => {
      const snapshotId = new BN(Date.now() + 100);
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );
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

      // The stablecoin mint is a real account owned by the token program (not the
      // vault program) — a stand-in for any attacker-supplied foreign account.
      await assertError(
        ctx.program.methods
          .addToDepositSnapshot()
          .accountsPartial({
            vault: ctx.vaultPda,
            snapshot: snapshotPda,
            authority: ctx.authorityKeypair.publicKey,
          })
          .remainingAccounts([{ pubkey: ctx.stablecoinMint, isWritable: false, isSigner: false }])
          .signers([ctx.authorityKeypair])
          .rpc(),
        'InvalidProposalOwner'
      );
    });

    it('add_to_redemption_snapshot rejects a remaining account not owned by the vault program', async () => {
      const snapshotId = new BN(Date.now() + 101);
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );
      await ctx.program.methods
        .createRedemptionSnapshot(snapshotId)
        .accountsPartial({
          vault: ctx.vaultPda,
          snapshot: snapshotPda,
          authority: ctx.authorityKeypair.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      await assertError(
        ctx.program.methods
          .addToRedemptionSnapshot()
          .accountsPartial({
            vault: ctx.vaultPda,
            snapshot: snapshotPda,
            authority: ctx.authorityKeypair.publicKey,
          })
          .remainingAccounts([{ pubkey: ctx.stablecoinMint, isWritable: false, isSigner: false }])
          .signers([ctx.authorityKeypair])
          .rpc(),
        'InvalidProposalOwner'
      );
    });
  });
});
