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
  PRICE_PRECISION,
} from '../vault/setup';
import type { TestContext } from '../vault/setup';

describe('pricing: redemption scenarios', () => {
  let ctx: TestContext;

  // Set authority-provided vToken price, run test, then restore.
  async function withPrice(price: BN, fn: () => Promise<void>): Promise<void> {
    await updateVtokenPrice(ctx, price);

    try {
      await fn();
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  }

  /** Settle a redemption and return the stablecoin payout amount. */
  async function settleRedemption(
    redemptionPda: import('@solana/web3.js').PublicKey,
    grossStablecoin: BN
  ): Promise<{ investorStablecoinAccount: import('@solana/web3.js').PublicKey; payout: number }> {
    const investorStablecoinAccount = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.stablecoinMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    await ctx.program.methods
      .settleRedemption(grossStablecoin)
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
    return { investorStablecoinAccount, payout: Number(stablecoinAccount.amount) };
  }

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // ------------------------------------------------------------------
  // Scenario 1: Basic redemption at price 6.0
  // Excel: price=6, redeem 10 vTokens -> 60 stablecoin
  // ------------------------------------------------------------------
  it('scenario 1: basic redemption at price=6.0, 10 vTokens -> ~60 stablecoin', async () => {
    await withPrice(new BN(6_000_000), async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens (6 decimals)

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Read authority-set price from vault state (settlement uses this)
      const vtokenPrice = await getVtokenPrice(ctx);
      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // 5% tolerance for exit fee
      expect(payout).toBeGreaterThan(0);
      expect(payout).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
      expect(payout).toBeLessThanOrEqual(expectedStablecoin * 1.05);
    });
  });

  // ------------------------------------------------------------------
  // Scenario 2: Redemption with fee-adjusted price
  // Admin sets price to 5.95 (reflecting off-chain fee deduction)
  // ------------------------------------------------------------------
  it('scenario 2: redemption with fee-adjusted price=5.95', async () => {
    await withPrice(new BN(5_950_000), async () => {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Read authority-set price from vault state
      const vtokenPrice = await getVtokenPrice(ctx);

      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // Payout = vtokens * price / 1e6 (5% tolerance for exit fee)
      expect(payout).toBeGreaterThan(0);
      expect(payout).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
      expect(payout).toBeLessThanOrEqual(expectedStablecoin * 1.05);
    });
  });

  // ------------------------------------------------------------------
  // Scenario 3: Price drop between creation and settlement (6.0 -> 4.0)
  // ------------------------------------------------------------------
  it('scenario 3: price drop 6.0->4.0, reduced payout', async () => {
    // Start at price 6.0
    await updateVtokenPrice(ctx, new BN(6_000_000));

    try {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Price drops to 4.0 before settlement
      await updateVtokenPrice(ctx, new BN(4_000_000));

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      // Read price after drop
      const vtokenPrice = await getVtokenPrice(ctx);

      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // 5% tolerance
      expect(payout).toBeGreaterThan(0);
      expect(payout).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
      expect(payout).toBeLessThanOrEqual(expectedStablecoin * 1.05);
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  });

  // ------------------------------------------------------------------
  // Scenario 4: Price drop with fee-adjusted reduction (6.0 -> 3.95)
  // ------------------------------------------------------------------
  it('scenario 4: price drop 6.0->3.95 with fee-adjusted reduction', async () => {
    const priceAccounts = {
      vault: ctx.vaultPda,
      authority: ctx.authorityKeypair.publicKey,
    };

    // Start at price 6.0
    await updateVtokenPrice(ctx, new BN(6_000_000));

    try {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Price drops to 3.95 (reflecting both market drop and fee impact)
      await updateVtokenPrice(ctx, new BN(3_950_000));

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const vtokenPrice = await getVtokenPrice(ctx);
      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // Transaction succeeds, payout reflects reduced price
      expect(payout).toBeGreaterThan(0);
      expect(payout).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
      expect(payout).toBeLessThanOrEqual(expectedStablecoin * 1.05);
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  });

  // ------------------------------------------------------------------
  // Scenario 5: Extreme -- very low price (minimal payout)
  // ------------------------------------------------------------------
  it('scenario 5: extreme low price, minimal payout, transaction succeeds', async () => {
    // Start at price 1.0
    await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));

    try {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Drop price to near-zero
      await updateVtokenPrice(ctx, new BN(1_000));

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const vtokenPrice = await getVtokenPrice(ctx);
      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);
      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // Transaction succeeds even at minimal price, payout >= 0
      expect(payout).toBeGreaterThanOrEqual(0);
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  });

  // ------------------------------------------------------------------
  // Scenario 6: Extreme -- massive price crash (6.0 -> 0.02)
  // ------------------------------------------------------------------
  it('scenario 6: massive price crash 6.0->0.02, minimal payout', async () => {
    // Start at price 6.0
    await updateVtokenPrice(ctx, new BN(6_000_000));

    try {
      const proposalId = nextRedemptionId(ctx);
      const vtokenAmount = new BN(10_000_000); // 10 vTokens

      const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

      // Massive price crash to $0.02
      await updateVtokenPrice(ctx, new BN(20_000));

      // Ensure vault has enough stablecoin for payout
      await mintTo(
        ctx.connection,
        ctx.walletKeypair,
        ctx.stablecoinMint,
        ctx.stablecoinVault,
        ctx.stablecoinMintAuthorityKeypair,
        1_000_000_000,
        undefined,
        undefined,
        TOKEN_PROGRAM_ID
      );

      const vtokenPrice = await getVtokenPrice(ctx);

      const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

      const { payout } = await settleRedemption(redemptionPda, new BN(expectedStablecoin));

      // Transaction succeeds, formula holds (5% tolerance)
      expect(payout).toBeGreaterThan(0);
      expect(payout).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
      expect(payout).toBeLessThanOrEqual(expectedStablecoin * 1.05);
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  });
});
