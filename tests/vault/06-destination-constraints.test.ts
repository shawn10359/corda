import { describe, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount } from '../helpers/token-shim';
import { Keypair } from '@solana/web3.js';
import BN from 'bn.js';
import { getTestContext, assertError, nextProposalId, nextRedemptionId, createProposal, createRedemptionProposal } from './setup';
import type { TestContext } from './setup';

describe('vault destination constraints', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  it('reject_investment: cannot refund stablecoin to a non-investor token account', async () => {
    const proposalId = nextProposalId(ctx);
    const stablecoinAmount = new BN(200_000_000);
    const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

    const attackerStablecoin = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.stablecoinMint,
      ctx.unauthorizedKeypair.publicKey,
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
          investorStablecoin: attackerStablecoin,
          stablecoinVault: ctx.stablecoinVault,
          stablecoinMint: ctx.stablecoinMint,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc(),
      'ConstraintTokenOwner'
    );
  });

  it('settle_investment: cannot mint vTokens to a non-investor token account', async () => {
    const proposalId = nextProposalId(ctx);
    const stablecoinAmount = new BN(200_000_000);
    const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

    const attackerVtoken = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.unauthorizedKeypair.publicKey,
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
          investorVtoken: attackerVtoken,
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

  it('settle_redemption: cannot pay stablecoin to a non-investor token account', async () => {
    const redemptionId = nextRedemptionId(ctx);
    const vtokenAmount = new BN(50_000_000);
    const { redemptionPda } = await createRedemptionProposal(ctx, redemptionId, vtokenAmount);

    const attackerStablecoin = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.stablecoinMint,
      ctx.unauthorizedKeypair.publicKey,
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
          investorStablecoin: attackerStablecoin,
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
});
