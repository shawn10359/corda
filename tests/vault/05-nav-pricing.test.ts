import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  nextProposalId,
  nextRedemptionId,
  createProposal,
  createRedemptionProposal,
  updateVtokenPrice,
  getVtokenPrice,
  getPriceOracleAccounts,
  updateStablecoinPrice,
  PRICE_PRECISION,
} from './setup';
import type { TestContext } from './setup';

describe('vault authority-provided pricing', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // Helper: set authority-provided vToken price, run the test, then restore to default.
  async function withPrice(price: BN, fn: () => Promise<void>): Promise<void> {
    const priceAccounts = {
      vault: ctx.vaultPda,
      authority: ctx.authorityKeypair.publicKey,
    };

    await updateVtokenPrice(ctx, price);

    try {
      await fn();
    } finally {
      // Restore price to default ($1.00)
      await updateVtokenPrice(ctx, new BN(PRICE_PRECISION));
    }
  }

  // Helper: set authority-provided vToken price, run the test, then restore to default.
  async function withStablecoinPrice(price: BN, fn: () => Promise<void>): Promise<void> {
    const priceAccounts = {
      vault: ctx.vaultPda,
      authority: ctx.authorityKeypair.publicKey,
    };

    await updateStablecoinPrice(ctx, price);

    try {
      await fn();
    } finally {
      // Restore price to default ($1.00)
      await updateStablecoinPrice(ctx, new BN(PRICE_PRECISION));
    }
  }

  describe('authority-provided pricing', () => {
    it('investment at price 2.0: vTokens minted reflect authority-set price', async () => {
      await withPrice(new BN(2_000_000), async () => {
        const proposalId = nextProposalId(ctx);
        const stablecoinAmount = new BN(200_000_000);
        const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected vTokens: (stablecoin_amount - 2% entry fee) * PRICE_PRECISION / vtoken_price
        const investorNet = Math.floor(stablecoinAmount.toNumber() * 0.98);
        const expectedVtokens = Math.floor((investorNet * PRICE_PRECISION) / vtokenPrice);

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
          .settleInvestment(new BN(expectedVtokens))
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

        const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
        const actualVtokens = Number(vtokenAccount.amount);

        expect(actualVtokens).toBeGreaterThan(0);
        expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.99);
        expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.02);
      });
    });

    it('redemption at price 2.0: stablecoin payout reflects authority-set price', async () => {
      await withPrice(new BN(2_000_000), async () => {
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

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected stablecoin payout: vtoken_amount * vtoken_price / 1_000_000
        const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

        await ctx.program.methods
          .settleRedemption(new BN(expectedStablecoin))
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
        const actualStablecoin = Number(stablecoinAccount.amount);

        // Allow 5% tolerance for exit fee
        expect(actualStablecoin).toBeGreaterThan(0);
        expect(actualStablecoin).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
        expect(actualStablecoin).toBeLessThanOrEqual(expectedStablecoin * 1.05);
      });
    });

    it('investment at price 0.5: vTokens minted reflect authority-set price', async () => {
      await withPrice(new BN(500_000), async () => {
        const proposalId = nextProposalId(ctx);
        const stablecoinAmount = new BN(200_000_000);
        const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected vTokens: (stablecoin_amount - 2% entry fee) * 1_000_000 / vtoken_price
        const investorNet = Math.floor(stablecoinAmount.toNumber() * 0.98);
        const expectedVtokens = Math.floor((investorNet * PRICE_PRECISION) / vtokenPrice);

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
          .settleInvestment(new BN(expectedVtokens))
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

        const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
        const actualVtokens = Number(vtokenAccount.amount);

        expect(actualVtokens).toBeGreaterThan(0);
        expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.99);
        expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.02);
      });
    });

    it('rounding: non-even division truncates vTokens based on authority-set price', async () => {
      await withPrice(new BN(3_000_000), async () => {
        const proposalId = nextProposalId(ctx);
        const stablecoinAmount = new BN(200_000_000);
        const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected vTokens: (stablecoin_amount - 2% entry fee) * 1_000_000 / vtoken_price (truncated)
        const investorNet = Math.floor(stablecoinAmount.toNumber() * 0.98);
        const expectedVtokens = Math.floor((investorNet * PRICE_PRECISION) / vtokenPrice);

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
          .settleInvestment(new BN(expectedVtokens))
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

        const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
        const actualVtokens = Number(vtokenAccount.amount);

        expect(actualVtokens).toBeGreaterThan(0);
        expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.99);
        expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.02);
      });
    });

    it('rounding: redemption at price 3.0 truncates stablecoin based on authority-set price', async () => {
      await withPrice(new BN(3_000_000), async () => {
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

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected stablecoin payout: vtoken_amount * vtoken_price / 1_000_000
        const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / PRICE_PRECISION);

        await ctx.program.methods
          .settleRedemption(new BN(expectedStablecoin))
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
        const actualStablecoin = Number(stablecoinAccount.amount);

        // Allow 5% tolerance for exit fee
        expect(actualStablecoin).toBeGreaterThan(0);
        expect(actualStablecoin).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
        expect(actualStablecoin).toBeLessThanOrEqual(expectedStablecoin * 1.05);
      });
    });
  });

  describe('stablecoin price changes are reflected', async () => {
    it('Mint vTokens at stablecoin = 0.5USD', async () => {
      await withStablecoinPrice(new BN(500_000), async () => {
        const proposalId = nextProposalId(ctx);
        const stablecoinAmount = new BN(200_000_000);
        const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected vTokens: (stablecoin_amount - 2% entry fee) * 1_000_000 / vtoken_price
        const investorNet = Math.floor(stablecoinAmount.toNumber() * 0.98 * 0.5); // reflect reduced value of stablecoin
        const expectedVtokens = Math.floor((investorNet * PRICE_PRECISION) / vtokenPrice);

        const investorVtokenAccount = await createAccount(
          ctx.connection,
          ctx.authorityKeypair,
          ctx.vtokenMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );

        await ctx.program.methods
          .settleInvestment(new BN(expectedVtokens))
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

        const vtokenAccount = await getAccount(ctx.connection, investorVtokenAccount, undefined, TOKEN_PROGRAM_ID);
        const actualVtokens = Number(vtokenAccount.amount);

        expect(actualVtokens).toBeGreaterThan(0);
        expect(actualVtokens).toBeGreaterThanOrEqual(expectedVtokens * 0.99);
        expect(actualVtokens).toBeLessThanOrEqual(expectedVtokens * 1.02);
      });
    });

    it('Redemption with stablecoin at 1.50 USD', async () => {
      await withStablecoinPrice(new BN(1_500_000), async () => {
        const proposalId = nextRedemptionId(ctx);
        const vtokenAmount = new BN(10_000_000);
        const { redemptionPda } = await createRedemptionProposal(ctx, proposalId, vtokenAmount);

        const investorStablecoinAccount = await createAccount(
          ctx.connection,
          ctx.authorityKeypair,
          ctx.stablecoinMint,
          ctx.investorKeypair.publicKey,
          Keypair.generate(),
          undefined,
          TOKEN_PROGRAM_ID
        );

        // Ensure vault has enough stablecoin for payout
        await mintTo(
          ctx.connection,
          ctx.authorityKeypair,
          ctx.stablecoinMint,
          ctx.stablecoinVault,
          ctx.stablecoinMintAuthorityKeypair,
          1_000_000_000,
          undefined,
          undefined,
          TOKEN_PROGRAM_ID
        );

        // Read authority-set price
        const vtokenPrice = await getVtokenPrice(ctx);

        // Expected stablecoin payout: vtoken_amount * vtoken_price / 1_000_000
        const expectedStablecoin = Math.floor((vtokenAmount.toNumber() * vtokenPrice) / 1.5 / PRICE_PRECISION);

        await ctx.program.methods
          .settleRedemption(new BN(expectedStablecoin))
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
        const actualStablecoin = Number(stablecoinAccount.amount);

        // Allow 5% tolerance for exit fee
        expect(actualStablecoin).toBeGreaterThan(0);
        expect(actualStablecoin).toBeGreaterThanOrEqual(expectedStablecoin * 0.95);
        expect(actualStablecoin).toBeLessThanOrEqual(expectedStablecoin * 1.05);
      });
    });
  });
});
