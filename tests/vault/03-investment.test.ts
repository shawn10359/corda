import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  buildInvestmentAttestation,
  getProposalPda,
  nextProposalId,
  createProposal,
  getPriceOracleAccounts,
  computeSettlementVtokens,
} from './setup';
import type { TestContext } from './setup';

describe('vault investment', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // ============================================================
  // Investor: create_investment_proposal
  // ============================================================

  describe('create_investment_proposal', () => {
    it('creates a proposal in Pending status, transfers stablecoin to vault, and increments pendingDepositStablecoin', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000); // 200 stablecoin, above threshold
      const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);

      // Mint stablecoin to investor
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        stablecoinAmount.toNumber(),
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Get initial balances
      const investorStablecoinBefore = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      const vaultStablecoinBefore = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const vaultBefore = await ctx.program.account.vault.fetch(ctx.vaultPda);
      const { attestationWitness, preInstruction } = buildInvestmentAttestation({
        ctx,
        investor: ctx.investorKeypair.publicKey,
        amount: stablecoinAmount,
        requestId: proposalId,
      });

      await ctx.program.methods
        .createInvestmentProposal({
          stablecoinAmount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          payer: ctx.investorKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry: ctx.vaultWhitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.investorKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);

      expect(proposal.vault.toBase58()).toBe(ctx.vaultPda.toBase58());
      expect(proposal.investor.toBase58()).toBe(ctx.investorKeypair.publicKey.toBase58());
      expect(proposal.stablecoinAmount.toNumber()).toBe(200_000_000);
      expect(proposal.status).toEqual({ pending: {} });
      expect(proposal.proposalId.toNumber()).toBe(proposalId.toNumber());

      // Verify stablecoin was transferred from investor to vault
      const investorStablecoinAfter = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      const vaultStablecoinAfter = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      // Investor pays the gross amount; the vault receives the net principal
      // while the 2% entry fee is held in the fee-escrow account.
      expect(Number(investorStablecoinAfter.amount)).toBe(Number(investorStablecoinBefore.amount) - stablecoinAmount.toNumber());
      expect(Number(vaultStablecoinAfter.amount)).toBe(Number(vaultStablecoinBefore.amount) + Math.floor(stablecoinAmount.toNumber() * 0.98));

      // Verify pendingDepositStablecoin was incremented
      const vaultAfter = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultAfter.pendingDepositStablecoin.toNumber()).toBe(vaultBefore.pendingDepositStablecoin.toNumber() + stablecoinAmount.toNumber());
    });

    it('rejects amount below min_investment', async () => {
      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);

      const belowMinAmount = new BN(500_000); // 0.5 stablecoin
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        belowMinAmount.toNumber(),
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      await assertError(
        (() => {
          const { attestationWitness, preInstruction } = buildInvestmentAttestation({
            ctx,
            investor: ctx.investorKeypair.publicKey,
            amount: belowMinAmount,
            requestId: proposalId,
          });
          return ctx.program.methods
            .createInvestmentProposal({
              stablecoinAmount: belowMinAmount,
              proposalId,
              attestationWitness,
            })
            .accountsPartial({
              vault: ctx.vaultPda,
              proposal: proposalPda,
              payer: ctx.investorKeypair.publicKey,
              investor: ctx.investorKeypair.publicKey,
              investorStablecoin: ctx.investorStablecoin,
              stablecoinVault: ctx.stablecoinVault,
              stablecoinMint: ctx.stablecoinMint,
              vtokenMint: ctx.vtokenMint,
              whitelistEntry: ctx.vaultWhitelistEntry,
              instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .preInstructions([preInstruction])
            .remainingAccounts(getPriceOracleAccounts(ctx))
            .signers([ctx.investorKeypair])
            .rpc();
        })(),
        'BelowMinimumInvestment'
      );
    });

    it('rejects when deposits are paused', async () => {
      // Pause deposits
      await ctx.program.methods
        .pause({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      await assertError(
        (() => {
          const amount = new BN(200_000_000);
          const { attestationWitness, preInstruction } = buildInvestmentAttestation({
            ctx,
            investor: ctx.investorKeypair.publicKey,
            amount,
            requestId: proposalId,
          });
          return ctx.program.methods
            .createInvestmentProposal({
              stablecoinAmount: new BN(200_000_000),
              proposalId,
              attestationWitness,
            })
            .accountsPartial({
              vault: ctx.vaultPda,
              proposal: proposalPda,
              payer: ctx.investorKeypair.publicKey,
              investor: ctx.investorKeypair.publicKey,
              investorStablecoin: ctx.investorStablecoin,
              stablecoinVault: ctx.stablecoinVault,
              stablecoinMint: ctx.stablecoinMint,
              vtokenMint: ctx.vtokenMint,
              whitelistEntry: ctx.vaultWhitelistEntry,
              instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .preInstructions([preInstruction])
            .remainingAccounts(getPriceOracleAccounts(ctx))
            .signers([ctx.investorKeypair])
            .rpc();
        })(),
        'DepositsPaused'
      );

      // Resume for subsequent tests
      await ctx.program.methods
        .resume({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('deposit succeeds when only redemptions are paused', async () => {
      // Pause only redemptions
      await ctx.program.methods
        .pause({ deposits: false, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        200_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const amount = new BN(200_000_000);
      const { attestationWitness, preInstruction } = buildInvestmentAttestation({
        ctx,
        investor: ctx.investorKeypair.publicKey,
        amount,
        requestId: proposalId,
      });

      // Should succeed because only redemptions are paused, not deposits
      await ctx.program.methods
        .createInvestmentProposal({
          stablecoinAmount: amount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          payer: ctx.investorKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry: ctx.vaultWhitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.investorKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ pending: {} });

      // Resume redemptions
      await ctx.program.methods
        .resume({ deposits: false, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();
    });
  });

  // ============================================================
  // Authority: reject_investment
  // ============================================================

  describe('reject_investment', () => {
    it('rejects a pending proposal and refunds stablecoin', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Get investor stablecoin balance before rejection
      const investorStablecoinBefore = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      const vaultStateBefore = await ctx.program.account.vault.fetch(ctx.vaultPda);

      await ctx.program.methods
        .rejectInvestment()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ rejected: {} });

      // Verify stablecoin was refunded to investor
      const investorStablecoinAfter = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      expect(Number(investorStablecoinAfter.amount)).toBe(Number(investorStablecoinBefore.amount) + stablecoinAmount.toNumber());
      const vaultStateAfter = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultStateAfter.outstandingInboundVolumeStablecoin.toString()).toBe(
        vaultStateBefore.outstandingInboundVolumeStablecoin.sub(stablecoinAmount).toString()
      );
      expect(vaultStateAfter.outstandingInboundTxCount.toString()).toBe(vaultStateBefore.outstandingInboundTxCount.sub(new BN(1)).toString());
    });

    it('cannot refund stablecoin to an account not owned by the proposal investor', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const attacker = Keypair.generate();
      const attackerStablecoin = await createAccount(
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
          .rejectInvestment()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: attackerStablecoin, // not owned by investor
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ConstraintTokenOwner'
      );
    });

    it('rejects already-processed proposal', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const settlementVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Settle it first
      await ctx.program.methods
        .settleInvestment(await computeSettlementVtokens(ctx, stablecoinAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorVtoken: settlementVtokenAccount,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          depositSnapshot: null,
        })
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.authorityKeypair])
        .rpc();

      // Try to reject settled proposal
      await assertError(
        ctx.program.methods
          .rejectInvestment()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: ctx.investorStablecoin,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ProposalAlreadyProcessed'
      );
    });

    it('rejects non-authority signer', async () => {
      const proposalId = nextProposalId(ctx);
      const { proposalPda } = await createProposal(ctx, proposalId);

      await assertError(
        ctx.program.methods
          .rejectInvestment()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.unauthorizedKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: ctx.investorStablecoin,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });
  });

  // ============================================================
  // Authority: transfer_to_tokenizer
  // ============================================================

  describe('transfer_to_tokenizer', () => {
    it('authority can transfer stablecoin to external tokenizer', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const vaultStablecoinBefore = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const tokenizerStablecoinBefore = await getAccount(ctx.connection, ctx.tokenizerStablecoin, undefined, TOKEN_PROGRAM_ID);
      const vaultStateBefore = await ctx.program.account.vault.fetch(ctx.vaultPda);

      await ctx.program.methods
        .transferToTokenizer()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          stablecoinVault: ctx.stablecoinVault,
          destination: ctx.tokenizerStablecoin,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ accepted: {} });

      const vaultStablecoinAfter = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const tokenizerStablecoinAfter = await getAccount(ctx.connection, ctx.tokenizerStablecoin, undefined, TOKEN_PROGRAM_ID);

      // Only the net principal is offramped; the entry fee stays in escrow.
      expect(Number(vaultStablecoinAfter.amount)).toBe(Number(vaultStablecoinBefore.amount) - Math.floor(stablecoinAmount.toNumber() * 0.98));
      expect(Number(tokenizerStablecoinAfter.amount)).toBe(Number(tokenizerStablecoinBefore.amount) + Math.floor(stablecoinAmount.toNumber() * 0.98));
      const vaultStateAfter = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultStateAfter.outstandingInboundVolumeStablecoin.toString()).toBe(vaultStateBefore.outstandingInboundVolumeStablecoin.toString());
      expect(vaultStateAfter.outstandingInboundTxCount.toString()).toBe(vaultStateBefore.outstandingInboundTxCount.toString());
    });

    it('is idempotent for already-accepted proposals', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      await ctx.program.methods
        .transferToTokenizer()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          stablecoinVault: ctx.stablecoinVault,
          destination: ctx.tokenizerStablecoin,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vaultStablecoinAfterFirst = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const tokenizerStablecoinAfterFirst = await getAccount(ctx.connection, ctx.tokenizerStablecoin, undefined, TOKEN_PROGRAM_ID);

      // Calling again should succeed but not transfer any additional stablecoin.
      await ctx.program.methods
        .transferToTokenizer()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          stablecoinVault: ctx.stablecoinVault,
          destination: ctx.tokenizerStablecoin,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ accepted: {} });

      const vaultStablecoinAfterSecond = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const tokenizerStablecoinAfterSecond = await getAccount(ctx.connection, ctx.tokenizerStablecoin, undefined, TOKEN_PROGRAM_ID);

      expect(Number(vaultStablecoinAfterSecond.amount)).toBe(Number(vaultStablecoinAfterFirst.amount));
      expect(Number(tokenizerStablecoinAfterSecond.amount)).toBe(Number(tokenizerStablecoinAfterFirst.amount));
    });

    it('rejects non-authority signer', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      await assertError(
        ctx.program.methods
          .transferToTokenizer()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.unauthorizedKeypair.publicKey,
            stablecoinVault: ctx.stablecoinVault,
            destination: ctx.tokenizerStablecoin,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('transfer fails if deposits paused', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      await ctx.program.methods
        .pause({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      await assertError(
        ctx.program.methods
          .transferToTokenizer()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            stablecoinVault: ctx.stablecoinVault,
            destination: ctx.tokenizerStablecoin,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'DepositsPaused'
      );

      // Resume
      await ctx.program.methods
        .resume({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();
    });
  });

  // ============================================================
  // Authority: settle_investment
  // ============================================================

  describe('settle_investment', () => {
    it('settles a pending proposal and mints vTokens', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const vaultBefore = await ctx.program.account.vault.fetch(ctx.vaultPda);
      const investorVtokenBefore = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);

      await ctx.program.methods
        .settleInvestment(await computeSettlementVtokens(ctx, stablecoinAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorVtoken: ctx.investorVtoken,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          depositSnapshot: null,
        })
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ settled: {} });

      // vTokens minted based on current TVL pricing
      const investorVtokenAfter = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);
      const vtokenMinted = Number(investorVtokenAfter.amount) - Number(investorVtokenBefore.amount);
      expect(vtokenMinted).toBeGreaterThan(0);

      // Verify pendingDepositStablecoin was decremented
      const vaultAfter = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vaultAfter.pendingDepositStablecoin.toNumber()).toBe(vaultBefore.pendingDepositStablecoin.toNumber() - stablecoinAmount.toNumber());
    });

    it('cannot settle a proposal to a vToken account not owned by the proposal investor', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const attacker = Keypair.generate();
      const attackerVtoken = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        attacker.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorVtoken: attackerVtoken, // not owned by investor
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ConstraintTokenOwner'
      );
    });

    it('rejects settlement by non-authority', async () => {
      const proposalId = nextProposalId(ctx);
      const { proposalPda } = await createProposal(ctx, proposalId);

      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.unauthorizedKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorVtoken: ctx.investorVtoken,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('rejects settlement when deposits are paused', async () => {
      const proposalId = nextProposalId(ctx);
      const { proposalPda } = await createProposal(ctx, proposalId);

      await ctx.program.methods
        .pause({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorVtoken: ctx.investorVtoken,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'DepositsPaused'
      );

      // Resume
      await ctx.program.methods
        .resume({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();
    });
  });

  // ============================================================
  // Full proposal lifecycle: create -> settle
  // ============================================================

  describe('full proposal lifecycle', () => {
    it('create -> transfer_to_tokenizer -> settle', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Verify pending
      let proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ pending: {} });

      const vaultStablecoinAfterProposal = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);

      // Transfer stablecoin to tokenizer
      await ctx.program.methods
        .transferToTokenizer()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          stablecoinVault: ctx.stablecoinVault,
          destination: ctx.tokenizerStablecoin,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ accepted: {} });

      const vaultStablecoinAfterTransfer = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      // Offramp moves the net principal only; the entry fee remains escrowed.
      expect(Number(vaultStablecoinAfterTransfer.amount)).toBe(Number(vaultStablecoinAfterProposal.amount) - Math.floor(stablecoinAmount.toNumber() * 0.98));

      // Settle with vTokens — for accepted (offramped) path, minting_amount is the actual amount to mint.
      // Use the stablecoin amount as the minting amount (simulates zero transit cost).
      const investorVtokenBefore = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);

      await ctx.program.methods
        .settleInvestment(await computeSettlementVtokens(ctx, stablecoinAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorVtoken: ctx.investorVtoken,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          depositSnapshot: null,
        })
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.authorityKeypair])
        .rpc();

      proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ settled: {} });

      // vTokens minted based on current TVL pricing
      const investorVtokenAfter = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);
      const vtokenMinted = Number(investorVtokenAfter.amount) - Number(investorVtokenBefore.amount);
      expect(vtokenMinted).toBeGreaterThan(0);
    });

    it('create -> reject (stablecoin refunded to investor)', async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const investorStablecoinBefore = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);

      await ctx.program.methods
        .rejectInvestment()
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorStablecoin: ctx.investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.status).toEqual({ rejected: {} });

      const investorStablecoinAfter = await getAccount(ctx.connection, ctx.investorStablecoin, undefined, TOKEN_PROGRAM_ID);
      expect(Number(investorStablecoinAfter.amount)).toBe(Number(investorStablecoinBefore.amount) + stablecoinAmount.toNumber());

      // Attempt to settle (will fail because proposal is rejected)
      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorVtoken: ctx.investorVtoken,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ProposalAlreadyProcessed'
      );
    });
  });

  // ============================================================
  // Immediate fee payout during settlement
  // ============================================================

  describe('immediate fee payout during settlement', () => {
    it('distributes entry fee profit to fee recipients at settlement', async () => {
      // Ensure entry fee is set so settlement generates fee profit
      await ctx.program.methods
        .updateVaultConfig({ complianceAuthority: null, minInvestment: null, entryFeeBps: 200, exitFeeBps: null, priceToleranceBps: null, oracleWrapper: null })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: null,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      // fee_recipient is pinned on the vault — use it (record its balance delta).
      const feeBefore = Number((await getAccount(ctx.connection, ctx.feeRecipient, undefined, TOKEN_PROGRAM_ID)).amount);

      // Create and settle an investment
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(200_000_000);
      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      const settlementVtokenAccount = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        ctx.investorKeypair.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      await ctx.program.methods
        .settleInvestment(await computeSettlementVtokens(ctx, stablecoinAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: ctx.investorKeypair.publicKey,
          investorVtoken: settlementVtokenAccount,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          feeRecipient: ctx.feeRecipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          depositSnapshot: null,
        })
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([ctx.authorityKeypair])
        .rpc();

      // Verify fee recipient received the entry fee profit immediately
      const feeAfter = Number((await getAccount(ctx.connection, ctx.feeRecipient, undefined, TOKEN_PROGRAM_ID)).amount);
      expect(feeAfter - feeBefore).toBeGreaterThan(0);
    });
  });
});
