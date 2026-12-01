import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  nextRedemptionId,
  createRedemptionProposal,
  updateVtokenPrice,
  getVtokenPrice,
  getPriceOracleAccounts,
  computeRedemptionGrossStablecoin,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

/**
 * Fee model integration tests.
 *
 * With the simplified model, management/performance fees are off-chain.
 * The fund authority provides the vToken price directly via updatePrice().
 * These tests exercise:
 * 1. Price changes between redemption creation and settlement
 * 2. Concurrent redemptions with interleaved settlements
 */
describe('vault fee model', () => {
  let ctx: TestContext;

  /** Set authority-provided price, run test, restore. */
  async function withPrice(price: BN, fn: () => Promise<void>): Promise<void> {
    await updateVtokenPrice(ctx, price);

    try {
      await fn();
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  }

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // ============================================================
  // 1. Price change between creation and settlement
  // ============================================================

  describe('price change between redemption creation and settlement', () => {
    it('payout is reduced when authority lowers price after creation', async () => {
      const startPrice = new BN(1_000_000);

      // Set up clean state at price $1.00
      await updateVtokenPrice(ctx, startPrice);

      // Step 1: Create a redemption at the start price.
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(100_000_000); // 100 vTokens
      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Step 2: Fund authority updates price to simulate fee-adjusted NAV
      // (in production, this would reflect management/performance fee impact)
      const reducedPrice = new BN(980_000); // 2% fee-like reduction
      await updateVtokenPrice(ctx, reducedPrice);

      // Step 3: Settle the redemption at the reduced price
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
        500_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Read the authority-set price (settlement uses this)
      const priceBeforeSettlement = await getVtokenPrice(ctx);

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

      const stablecoinAccount = await getAccount(ctx.connection, investorStablecoinAccount, undefined, TOKEN_PROGRAM_ID);
      const actualPayout = Number(stablecoinAccount.amount);

      // Payout should reflect the reduced price (authority simulated fee impact)
      const grossSettlementPayout = Math.floor((vtokenAmount.toNumber() * priceBeforeSettlement) / PRICE_PRECISION);
      expect(actualPayout).toBeGreaterThan(0);
      expect(actualPayout).toBeLessThanOrEqual(grossSettlementPayout);

      // Restore
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    });
  });

  // ============================================================
  // 2. Concurrent redemptions with interleaved settlements
  // ============================================================

  describe('concurrent redemptions with interleaved settlements', () => {
    it('two redemptions created and settled in reverse order', async () => {
      await withPrice(new BN(PRICE_PRECISION), async () => {
        const vtokenAmountA = new BN(40_000_000); // 40 vTokens
        const vtokenAmountB = new BN(60_000_000); // 60 vTokens

        // Create redemption A
        const proposalIdA = nextRedemptionId(ctx);
        const { redemptionPda: redemptionPdaA } = await createRedemptionProposal(ctx, proposalIdA, vtokenAmountA);

        // Create redemption B
        const proposalIdB = nextRedemptionId(ctx);
        const { redemptionPda: redemptionPdaB } = await createRedemptionProposal(ctx, proposalIdB, vtokenAmountB);

        // Read authority-set price (settlement uses this)
        const price = await getVtokenPrice(ctx);

        // Mint stablecoin to cover both payouts
        await mintTo(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.stablecoinVault,
          ctx.stablecoinMintAuthorityKeypair,
          500_000_000,
          undefined,
          undefined,
          TOKEN_PROGRAM_ID
        );

        // Settle B first (reverse order)
        const investorStablecoinB = await createAccount(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );

        await ctx.program.methods
          .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmountB))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPdaB,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: investorStablecoinB,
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

        // Settle A
        const investorStablecoinA = await createAccount(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );

        await ctx.program.methods
          .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmountA))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPdaA,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: investorStablecoinA,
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

        // Both payouts should be reasonable relative to the actual vToken price.
        const payoutA = Number((await getAccount(ctx.connection, investorStablecoinA, undefined, TOKEN_PROGRAM_ID)).amount);
        const payoutB = Number((await getAccount(ctx.connection, investorStablecoinB, undefined, TOKEN_PROGRAM_ID)).amount);

        // Compute expected payouts using the actual price.
        const expectedPayoutA = (vtokenAmountA.toNumber() * price) / PRICE_PRECISION;
        const expectedPayoutB = (vtokenAmountB.toNumber() * price) / PRICE_PRECISION;

        expect(payoutA).toBeGreaterThan(0);
        expect(payoutB).toBeGreaterThan(0);
        // Payouts should be within 10% of expected (accounts for exit fees).
        expect(payoutA).toBeLessThanOrEqual(expectedPayoutA * 1.1);
        expect(payoutB).toBeLessThanOrEqual(expectedPayoutB * 1.1);
        expect(payoutA).toBeGreaterThanOrEqual(expectedPayoutA * 0.9);
        expect(payoutB).toBeGreaterThanOrEqual(expectedPayoutB * 0.9);
      });
    });

    it('pricing is consistent regardless of settlement order', async () => {
      await withPrice(new BN(2_000_000), async () => {
        const vtokenAmount = new BN(50_000_000); // 50 vTokens each

        // Create two identical redemptions
        const proposalId1 = nextRedemptionId(ctx);
        const { redemptionPda: pda1 } = await createRedemptionProposal(ctx, proposalId1, vtokenAmount);
        const proposalId2 = nextRedemptionId(ctx);
        const { redemptionPda: pda2 } = await createRedemptionProposal(ctx, proposalId2, vtokenAmount);

        // Mint stablecoin for payouts
        await mintTo(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.stablecoinVault,
          ctx.stablecoinMintAuthorityKeypair,
          500_000_000,
          undefined,
          undefined,
          TOKEN_PROGRAM_ID
        );

        // Settle first one
        const stablecoin1 = await createAccount(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );
        await ctx.program.methods
          .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmount))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: pda1,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: stablecoin1,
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

        // Settle second one
        const stablecoin2 = await createAccount(
          ctx.connection,
          ctx.walletKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );
        await ctx.program.methods
          .settleRedemption(await computeRedemptionGrossStablecoin(ctx, vtokenAmount))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: pda2,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: stablecoin2,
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

        const payout1 = Number((await getAccount(ctx.connection, stablecoin1, undefined, TOKEN_PROGRAM_ID)).amount);
        const payout2 = Number((await getAccount(ctx.connection, stablecoin2, undefined, TOKEN_PROGRAM_ID)).amount);

        // Both payouts should be positive.
        expect(payout1).toBeGreaterThan(0);
        expect(payout2).toBeGreaterThan(0);

        // Both payouts should be very close — same vtoken amount, same price.
        // Use 5% tolerance since createRedemptionProposal cycles can shift state
        // between the two proposals.
        const diff = Math.abs(payout1 - payout2);
        const tolerance = Math.max(payout1, payout2) * 0.05; // 5% tolerance
        expect(diff).toBeLessThanOrEqual(tolerance);
      });
    });
  });
});
