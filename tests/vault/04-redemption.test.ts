import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  buildRedemptionAttestation,
  getRedemptionPda,
  nextRedemptionId,
  mintVTokensViaInvestment,
  createRedemptionProposal,
  getVaultWhitelistEntryPda,
  getStablecoinForVtokens,
  getVtokenPrice,
  updateVtokenPrice,
  getPriceOracleAccounts,
  computeRedemptionGrossStablecoin,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

describe('vault redemption', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  const redemptionAttestation = (investor: PublicKey, amount: BN, requestId: BN) => {
    return buildRedemptionAttestation({
      ctx,
      investor,
      amount,
      requestId,
    });
  };

  // ============================================================
  // Investor: create_redemption_proposal
  // ============================================================

  describe('create_redemption_proposal', () => {
    it('creates a redemption proposal, locks vTokens in escrow, and updates vtokenToRedeem', async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(100_000_000); // 100 vTokens

      const investorVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const investmentAmount = await getStablecoinForVtokens(ctx, vtokenAmount);
      await mintVTokensViaInvestment(ctx, investorVtokenAccount, investmentAmount);

      // Get vault state and vToken balance AFTER investment, BEFORE redemption
      const vaultBefore = await ctx.program.account.vault.fetch(ctx.vaultPda);
      const vtokenAccountBefore = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const vtokenBalanceBefore = Number(vtokenAccountBefore.amount);

      const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);
      const { attestationWitness, preInstruction } = redemptionAttestation(ctx.investorKeypair.publicKey, vtokenAmount, proposalId);
      await ctx.program.methods
        .createRedemptionProposal({
          vtokenAmount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          payer: ctx.investorKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          investorVtoken: investorVtokenAccount,
          vtokenVault: ctx.vtokenVault,
          stablecoinVault: ctx.stablecoinVault,
          whitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.investorKeypair])
        .rpc();

      const proposal = await ctx.program.account.redemptionProposal.fetch(redemptionPda);

      expect(proposal.vault.toBase58()).toBe(ctx.vaultPda.toBase58());
      expect(proposal.investor.toBase58()).toBe(ctx.investorKeypair.publicKey.toBase58());
      expect(proposal.vtokenAmount.toNumber()).toBe(100_000_000);
      expect(proposal.expectedStablecoinAmount.toNumber()).toBeGreaterThan(0);
      expect(proposal.status).toEqual({ pending: {} });
      expect(proposal.proposalId.toNumber()).toBe(proposalId.toNumber());

      // Verify vTokens were transferred to escrow
      const vtokenAccountAfter = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      expect(vtokenAccountAfter.isFrozen).toBe(false);
      expect(Number(vtokenAccountAfter.amount)).toBe(vtokenBalanceBefore - vtokenAmount.toNumber());

      // Verify vault state updated
      const vaultAfter = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultAfter.vtokenToRedeem.toNumber()).toBe(vaultBefore.vtokenToRedeem.toNumber() + vtokenAmount.toNumber());
      expect(vaultAfter.outstandingOutboundVolumeStablecoin.toString()).toBe(
        vaultBefore.outstandingOutboundVolumeStablecoin.add(proposal.expectedStablecoinAmount).toString()
      );
      expect(vaultAfter.outstandingOutboundTxCount.toString()).toBe(vaultBefore.outstandingOutboundTxCount.add(new BN(1)).toString());
    });

    it('rejects when redemptions are paused', async () => {
      const investorVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const investmentStablecoin = await getStablecoinForVtokens(ctx, new BN(100_000_000));
      await mintVTokensViaInvestment(ctx, investorVtokenAccount, investmentStablecoin);

      await ctx.program.methods
        .pause({ deposits: false, redemptions: true })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposalId = nextRedemptionId(ctx);
      const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);

      await assertError(
        (() => {
          const amount = new BN(100_000_000);
          const { attestationWitness, preInstruction } = redemptionAttestation(ctx.investorKeypair.publicKey, amount, proposalId);
          return ctx.program.methods
            .createRedemptionProposal({
              vtokenAmount: amount,
              proposalId,
              attestationWitness,
            })
            .accountsPartial({
              vault: ctx.vaultPda,
              proposal: redemptionPda,
              payer: ctx.investorKeypair.publicKey,
              investor: ctx.investorKeypair.publicKey,
              vtokenMint: ctx.vtokenMint,
              investorVtoken: investorVtokenAccount,
              vtokenVault: ctx.vtokenVault,
              stablecoinVault: ctx.stablecoinVault,
              whitelistEntry,
              instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .preInstructions([preInstruction])
            .signers([ctx.investorKeypair])
            .rpc();
        })(),
        'RedemptionsPaused'
      );

      await ctx.program.methods
        .resume({ deposits: false, redemptions: true })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('redemption succeeds when only deposits are paused', async () => {
      const investorVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const investmentStablecoin = await getStablecoinForVtokens(ctx, new BN(100_000_000));
      await mintVTokensViaInvestment(ctx, investorVtokenAccount, investmentStablecoin);

      // Pause only deposits
      await ctx.program.methods
        .pause({ deposits: true, redemptions: false })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposalId = nextRedemptionId(ctx);
      const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);

      // Should succeed because only deposits are paused, not redemptions
      const amount = new BN(100_000_000);
      const { attestationWitness, preInstruction } = redemptionAttestation(ctx.investorKeypair.publicKey, amount, proposalId);
      await ctx.program.methods
        .createRedemptionProposal({
          vtokenAmount: amount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          payer: ctx.investorKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          investorVtoken: investorVtokenAccount,
          vtokenVault: ctx.vtokenVault,
          stablecoinVault: ctx.stablecoinVault,
          whitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.investorKeypair])
        .rpc();

      const proposal = await ctx.program.account.redemptionProposal.fetch(redemptionPda);
      expect(proposal.status).toEqual({ pending: {} });

      // Resume deposits
      await ctx.program.methods
        .resume({ deposits: true, redemptions: false })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('rejects when investor has insufficient vTokens', async () => {
      const investmentAmount = new BN(100_000_001);
      const investorVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      await mintVTokensViaInvestment(ctx, investorVtokenAccount, investmentAmount);

      const proposalId = nextRedemptionId(ctx);
      const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);

      await assertError(
        (() => {
          const amount = new BN(200_000_000);
          const { attestationWitness, preInstruction } = redemptionAttestation(ctx.investorKeypair.publicKey, amount, proposalId);
          return ctx.program.methods
            .createRedemptionProposal({
              vtokenAmount: amount,
              proposalId,
              attestationWitness,
            })
            .accountsPartial({
              vault: ctx.vaultPda,
              proposal: redemptionPda,
              payer: ctx.investorKeypair.publicKey,
              investor: ctx.investorKeypair.publicKey,
              vtokenMint: ctx.vtokenMint,
              investorVtoken: investorVtokenAccount,
              vtokenVault: ctx.vtokenVault,
              stablecoinVault: ctx.stablecoinVault,
              whitelistEntry,
              instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .preInstructions([preInstruction])
            .signers([ctx.investorKeypair])
            .rpc();
        })(),
        'InsufficientBalance'
      );
    });
  });

  // ============================================================
  // Authority: settle_redemption
  // ============================================================

  describe('settle_redemption', () => {
    it('settles a pending redemption and transfers stablecoin', async () => {
      const vaultBeforeCreate = await ctx.program.account.vault.fetch(ctx.vaultPda);
      const vtokenToRedeemBefore = vaultBeforeCreate.vtokenToRedeem.toNumber();

      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(100_000_000);
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      const investorStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      await ctx.program.methods
        .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: investorStablecoinAccount,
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

      const proposal = await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda);
      expect(proposal).toBeNull();

      const investorStablecoinAccountInfo = await getAccount(ctx.connection, investorStablecoinAccount, undefined, TOKEN_PROGRAM_ID);
      const stablecoinReceived = Number(investorStablecoinAccountInfo.amount);
      expect(stablecoinReceived).toBeGreaterThan(0);

      // vtoken_to_redeem should be decremented back to what it was before this test
      const vaultAfterSettle = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultAfterSettle.vtokenToRedeem.toNumber()).toBe(vtokenToRedeemBefore);
    });

    it('cannot settle a redemption to a stablecoin account not owned by the investor', async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      const attacker = Keypair.generate();
      const sig = await ctx.connection.requestAirdrop(attacker.publicKey, 2e9);
      const latest = await ctx.connection.getLatestBlockhash();
      await ctx.connection.confirmTransaction({ signature: sig, ...latest });

      const attackerStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        attacker.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await assertError(
        ctx.program.methods
          .settleRedemption(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: attackerStablecoinAccount, // not owned by investor
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenVault: ctx.vtokenVault,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,

            tokenProgram: TOKEN_PROGRAM_ID,
            redemptionSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ConstraintTokenOwner'
      );
    });

    it('rejects settlement by non-authority', async () => {
      const proposalId = nextRedemptionId(ctx);
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId);

      const investorStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      await assertError(
        ctx.program.methods
          .settleRedemption(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            authority: ctx.unauthorizedKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: investorStablecoinAccount,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenVault: ctx.vtokenVault,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            redemptionSnapshot: null,
          })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('rejects settlement when redemptions are paused', async () => {
      const proposalId = nextRedemptionId(ctx);
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId);

      const investorStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      await ctx.program.methods
        .pause({ deposits: false, redemptions: true })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      await assertError(
        ctx.program.methods
          .settleRedemption(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: investorStablecoinAccount,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenVault: ctx.vtokenVault,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,

            tokenProgram: TOKEN_PROGRAM_ID,
            redemptionSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'RedemptionsPaused'
      );

      // Resume
      await ctx.program.methods
        .resume({ deposits: false, redemptions: true })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('rejects settlement when vault has insufficient stablecoin', async () => {
      // Get vTokens via investment
      const investorVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const investStablecoin = await getStablecoinForVtokens(ctx, new BN(10_000_000));
      await mintVTokensViaInvestment(ctx, investorVtokenAccount, investStablecoin);

      const originalPrice = await getVtokenPrice(ctx);
      try {
        // Set price so that 1 vToken's payout exceeds vault stablecoin.
        const vaultStablecoinAcc = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
        const vaultBal = BigInt(vaultStablecoinAcc.amount.toString());
        const hugePrice = new BN((vaultBal * 2n).toString());

        await updateVtokenPrice(ctx, hugePrice);

        const vtokenAmount = new BN(PRICE_PRECISION); // 1 vToken
        const proposalId = nextRedemptionId(ctx);
        const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
        const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);
        const { attestationWitness, preInstruction } = redemptionAttestation(ctx.investorKeypair.publicKey, vtokenAmount, proposalId);

        await ctx.program.methods
          .createRedemptionProposal({ vtokenAmount, proposalId, attestationWitness })
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            payer: ctx.investorKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            vtokenMint: ctx.vtokenMint,
            investorVtoken: investorVtokenAccount,
            vtokenVault: ctx.vtokenVault,
            stablecoinVault: ctx.stablecoinVault,
            whitelistEntry,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .preInstructions([preInstruction])
          .remainingAccounts(getPriceOracleAccounts(ctx))
          .signers([ctx.investorKeypair])
          .rpc();

        const investorStablecoinAccount = await createAccount(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );

        // Settlement should fail — vault doesn't have enough stablecoin.
        // Pass a gross_stablecoin that exceeds vault stablecoin to trigger the check.
        await assertError(
          ctx.program.methods
            .settleRedemption(new BN('1000000000000000'))
            .accountsPartial({
              vault: ctx.vaultPda,
              proposal: redemptionPda,
              authority: ctx.authorityKeypair.publicKey,
              investor: ctx.investorKeypair.publicKey,
              investorStablecoin: investorStablecoinAccount,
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
            .rpc(),
          'InsufficientBalance'
        );
      } finally {
        try {
          const safePrice = new BN(Math.max(originalPrice, PRICE_PRECISION));
          await updateVtokenPrice(ctx, safePrice);
        } catch (_) {}
      }
    });
  });

  // ============================================================
  // Full redemption lifecycle
  // ============================================================

  describe('full redemption lifecycle', () => {
    it('create -> settle', async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(50_000_000);
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      const investorStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        100_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const proposalBefore = await ctx.program.account.redemptionProposal.fetch(redemptionPda);
      expect(proposalBefore.status).toEqual({ pending: {} });

      await ctx.program.methods
        .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: investorStablecoinAccount,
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

      const proposalAfter = await ctx.program.account.redemptionProposal.fetchNullable(redemptionPda);
      expect(proposalAfter).toBeNull();

      const stablecoinAccount = await getAccount(ctx.connection, investorStablecoinAccount, undefined, TOKEN_PROGRAM_ID);
      const stablecoinReceived = Number(stablecoinAccount.amount);
      expect(stablecoinReceived).toBeGreaterThan(0);
    });

    it('cannot settle the same proposal twice', async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(50_000_000);
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      const investorStablecoinAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // First settle succeeds
      await ctx.program.methods
        .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: investorStablecoinAccount,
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

      // Second settle fails — the proposal PDA was closed by the first settle,
      // so Anchor's account-loading step rejects the call.
      await assertError(
        ctx.program.methods
          .settleRedemption(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: investorStablecoinAccount,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenVault: ctx.vtokenVault,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,

            tokenProgram: TOKEN_PROGRAM_ID,
            redemptionSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc()
      );
    });
  });
});
