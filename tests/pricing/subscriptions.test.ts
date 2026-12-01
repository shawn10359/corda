import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair } from '@solana/web3.js';
import BN from 'bn.js';
import { getTestContext, nextProposalId, createProposal, updateVtokenPrice, getVtokenPrice, getPriceOracleAccounts, PRICE_PRECISION } from '../vault/setup';
import type { TestContext } from '../vault/setup';

describe('pricing: subscription scenarios', () => {
  let ctx: TestContext;

  // Set authority price, run test, restore.
  async function withPrice(price: BN, fn: () => Promise<void>): Promise<void> {
    await updateVtokenPrice(ctx, price);
    try {
      await fn();
    } finally {
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  }

  /** Settle a large investment proposal and return the vToken account. */
  async function settleInvestment(proposalPda: import('@solana/web3.js').PublicKey, expectedVtokens: BN): Promise<import('@solana/web3.js').PublicKey> {
    const investorVtokenAccount = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    await ctx.program.methods
      .settleInvestment(expectedVtokens)
      .accountsPartial({
        vault: ctx.vaultPda,
        proposal: proposalPda,
        authority: ctx.authorityKeypair.publicKey,
        investor: ctx.investorKeypair.publicKey,
        investorVtoken: investorVtokenAccount,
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

    return investorVtokenAccount;
  }

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // ------------------------------------------------------------------
  // Scenario 1: Basic subscription (no fees)
  // price=6.0, invest 101 stablecoin -> ~16.83 vTokens
  // ------------------------------------------------------------------
  it('scenario 1: basic subscription at price=6.0', async () => {
    await withPrice(new BN(6_000_000), async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000); // 101 stablecoin (must exceed 100 threshold)

      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Read authority-set price
      const vtokenPrice = await getVtokenPrice(ctx);

      // Expected: stablecoin * 1e6 / price
      const expectedVtokens = Math.floor((stablecoinAmount.toNumber() * PRICE_PRECISION) / vtokenPrice);

      const investorVtokenAccount = await settleInvestment(proposalPda, new BN(expectedVtokens));

      const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const actualVtokens = Number(vtokenAccount.amount);

      // Allow 5% tolerance for fee accrual during settlement
      expect(actualVtokens).toBeGreaterThan(0);
      expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.95);
      expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.05);
    });
  });

  // ------------------------------------------------------------------
  // Scenario 2: Subscription with accrued fees
  // price ~= 5.95, invest 101 stablecoin
  // ------------------------------------------------------------------
  it('scenario 2: subscription with price 5.95 (fee-adjusted)', async () => {
    await withPrice(new BN(5_950_000), async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000); // 101 stablecoin (must exceed 100 threshold)

      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Read authority-set price
      const vtokenPrice = await getVtokenPrice(ctx);

      const expectedVtokens = Math.floor((stablecoinAmount.toNumber() * PRICE_PRECISION) / vtokenPrice);

      const investorVtokenAccount = await settleInvestment(proposalPda, new BN(expectedVtokens));

      const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const actualVtokens = Number(vtokenAccount.amount);

      // Verify minted = stablecoin * 1e6 / price (5% tolerance)
      expect(actualVtokens).toBeGreaterThan(0);
      expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.95);
      expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.05);
    });
  });

  // ------------------------------------------------------------------
  // Scenario 3: Subscription with spread (net 99 stablecoin enters vault)
  // Price slightly lower to simulate spread. vTokens are still minted
  // for the full deposit; the spread only affects subsequent pricing.
  // ------------------------------------------------------------------
  it('scenario 3: net 99 stablecoin investment (simulated spread via lower price)', async () => {
    // Price reflects only 99 out of 101 stablecoin entering, so slightly below 6.0
    await withPrice(new BN(5_940_000), async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000); // 101 stablecoin (must exceed 100 threshold)

      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Read authority-set price
      const vtokenPrice = await getVtokenPrice(ctx);

      // On-chain mints vTokens based on full deposit amount (101 stablecoin)
      const expectedVtokens = Math.floor((stablecoinAmount.toNumber() * PRICE_PRECISION) / vtokenPrice);

      const investorVtokenAccount = await settleInvestment(proposalPda, new BN(expectedVtokens));

      const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const actualVtokens = Number(vtokenAccount.amount);

      // 5% tolerance
      expect(actualVtokens).toBeGreaterThan(0);
      expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.95);
      expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.05);
    });
  });

  // ------------------------------------------------------------------
  // Scenario 4: Price jump (6.0 -> 7.95)
  // Fewer vTokens minted due to higher price
  // ------------------------------------------------------------------
  it('scenario 4: price jump to 7.95, fewer vTokens minted', async () => {
    await withPrice(new BN(7_950_000), async () => {
      const proposalId = nextProposalId(ctx);
      const stablecoinAmount = new BN(101_000_000); // 101 stablecoin (must exceed 100 threshold)

      const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

      // Read authority-set price
      const vtokenPrice = await getVtokenPrice(ctx);
      const priceInStablecoin = vtokenPrice / PRICE_PRECISION;

      // Price should be significantly above 6.0
      expect(priceInStablecoin).toBeGreaterThan(6.0);

      const expectedVtokens = Math.floor((stablecoinAmount.toNumber() * PRICE_PRECISION) / vtokenPrice);

      const investorVtokenAccount = await settleInvestment(proposalPda, new BN(expectedVtokens));

      const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
      const actualVtokens = Number(vtokenAccount.amount);

      // Fewer vTokens than scenario 1 due to higher price
      // 5% tolerance for fee accrual during settlement
      expect(actualVtokens).toBeGreaterThan(0);
      expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.95);
      expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.05);
    });
  });
});
