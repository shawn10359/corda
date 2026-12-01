import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  buildInvestmentAttestation,
  nextProposalId,
  getProposalPda,
  getPriceOracleAccounts,
  getVaultWhitelistEntryPda,
  computeSettlementVtokens,
} from './setup';
import type { TestContext } from './setup';

describe('vault investment settlement', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  describe('settle_investment', () => {
    it('creates a proposal, transfers stablecoin to vault, and settles vTokens', async () => {
      const investor = Keypair.generate();
      const sig = await ctx.connection.requestAirdrop(investor.publicKey, 2e9);
      const latest = await ctx.connection.getLatestBlockhash();
      await ctx.connection.confirmTransaction({ signature: sig, ...latest });

      const investorStablecoin = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        investor.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const investorVtoken = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        investor.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, investor.publicKey, proposalId);

      const stablecoinAmount = new BN(150_000_000); // 150 stablecoin (above threshold)

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        stablecoinAmount.toNumber(),
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const vaultStablecoinBefore = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      const { attestationWitness, preInstruction } = buildInvestmentAttestation({
        ctx,
        investor: investor.publicKey,
        amount: stablecoinAmount,
        requestId: proposalId,
      });

      // Whitelist the investor before creating the proposal.
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, investor.publicKey);
      await ctx.program.methods
        .addToVtokenWhitelist(investor.publicKey)
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      await ctx.program.methods
        .createInvestmentProposal({
          stablecoinAmount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          payer: investor.publicKey,
          investor: investor.publicKey,
          investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([investor])
        .rpc();

      const proposal = await ctx.program.account.investmentProposal.fetch(proposalPda);
      expect(proposal.vault.toBase58()).toBe(ctx.vaultPda.toBase58());
      expect(proposal.investor.toBase58()).toBe(investor.publicKey.toBase58());
      expect(proposal.stablecoinAmount.toNumber()).toBe(stablecoinAmount.toNumber());
      expect(proposal.status).toEqual({ pending: {} });
      expect(proposal.proposalId.toNumber()).toBe(proposalId.toNumber());

      const vaultStablecoinAfter = await getAccount(ctx.connection, ctx.stablecoinVault, undefined, TOKEN_PROGRAM_ID);
      // The vault receives the net principal; the 2% entry fee is escrowed.
      expect(Number(vaultStablecoinAfter.amount)).toBe(Number(vaultStablecoinBefore.amount) + Math.floor(stablecoinAmount.toNumber() * 0.98));

      // Settle — accrue fees, mint vTokens based on TVL pricing
      await ctx.program.methods
        .settleInvestment(await computeSettlementVtokens(ctx, stablecoinAmount))
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          authority: ctx.authorityKeypair.publicKey,
          investor: investor.publicKey,
          investorVtoken,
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

      const vtokenAfter = await getAccount(ctx.connection, investorVtoken, undefined, TOKEN_PROGRAM_ID);
      expect(Number(vtokenAfter.amount)).toBeGreaterThan(0);
    });

    it('cannot settle a proposal to a vToken account not owned by the investor', async () => {
      const investor = Keypair.generate();
      const attacker = Keypair.generate();
      for (const kp of [investor, attacker]) {
        const sig = await ctx.connection.requestAirdrop(kp.publicKey, 2e9);
        const latest = await ctx.connection.getLatestBlockhash();
        await ctx.connection.confirmTransaction({ signature: sig, ...latest });
      }

      const investorStablecoin = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        investor.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );
      const attackerVtoken = await createAccount(
        ctx.connection,
        ctx.walletKeypair,
        ctx.vtokenMint,
        attacker.publicKey,
        Keypair.generate(),
        undefined,
        TOKEN_PROGRAM_ID
      );

      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, investor.publicKey, proposalId);
      const stablecoinAmount = new BN(150_000_000); // 150 stablecoin (above threshold)

      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        investorStablecoin,
        ctx.stablecoinMintAuthorityKeypair,
        stablecoinAmount.toNumber(),
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );
      const { attestationWitness, preInstruction } = buildInvestmentAttestation({
        ctx,
        investor: investor.publicKey,
        amount: stablecoinAmount,
        requestId: proposalId,
      });

      // Whitelist the investor before creating the proposal.
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, investor.publicKey);
      await ctx.program.methods
        .addToVtokenWhitelist(investor.publicKey)
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      await ctx.program.methods
        .createInvestmentProposal({
          stablecoinAmount,
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: proposalPda,
          payer: investor.publicKey,
          investor: investor.publicKey,
          investorStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .remainingAccounts(getPriceOracleAccounts(ctx))
        .signers([investor])
        .rpc();

      // Attempt to redirect settlement to an attacker's vToken account.
      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: proposalPda,
            authority: ctx.authorityKeypair.publicKey,
            investor: investor.publicKey,
            investorVtoken: attackerVtoken, // not owned by investor
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .remainingAccounts(getPriceOracleAccounts(ctx))
          .signers([ctx.authorityKeypair])
          .rpc(),
        'ConstraintTokenOwner'
      );
    });
  });
});
