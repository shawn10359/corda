import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID, createAccount, createTransferCheckedInstruction, getAccount, mintTo } from '../helpers/token-shim';
import { Keypair, SystemProgram, Transaction, sendAndConfirmTransaction, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  mintVTokensViaInvestment,
  getVaultWhitelistEntryPda,
  getProposalPda,
  getRedemptionPda,
  nextProposalId,
  nextRedemptionId,
  buildInvestmentAttestation,
  buildRedemptionAttestation,
  getPriceOracleAccounts,
  computeSettlementVtokens,
} from './setup';
import type { TestContext } from './setup';

// SPL Token program error 0x11 (decimal 17) — AccountFrozen. Surfaced in
// the stringified RPC error when a transfer/mint touches a frozen account.
const SPL_ERR_ACCOUNT_FROZEN = '0x11';

describe('vault freeze / thaw', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  it('authority can freeze and thaw a vToken account; isFrozen toggles', async () => {
    // Holder is a fresh, non-whitelisted wallet — freeze must work
    // regardless of whitelist status (compliance hammer).
    const stranger = Keypair.generate();
    const holder = await createAccount(ctx.connection, ctx.walletKeypair, ctx.vtokenMint, stranger.publicKey, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);

    await ctx.program.methods
      .freezeVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: holder,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    const afterFreeze = await getAccount(ctx.connection, holder, undefined, TOKEN_PROGRAM_ID);
    expect(afterFreeze.isFrozen).toBe(true);

    await ctx.program.methods
      .thawVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: holder,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    const afterThaw = await getAccount(ctx.connection, holder, undefined, TOKEN_PROGRAM_ID);
    expect(afterThaw.isFrozen).toBe(false);
  });

  it('a frozen vToken account cannot send transfers', async () => {
    // Mint vT to the investor, then freeze their account.
    await mintVTokensViaInvestment(ctx, ctx.investorVtoken, new BN(200_000_000));
    const before = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);
    expect(Number(before.amount)).toBeGreaterThan(0);

    await ctx.program.methods
      .freezeVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: ctx.investorVtoken,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    // Attempt to transfer 1 vT out — should fail because the source is frozen.
    const destination = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.walletKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );
    const ix = createTransferCheckedInstruction(
      ctx.investorVtoken,
      ctx.vtokenMint,
      destination,
      ctx.investorKeypair.publicKey,
      1,
      ctx.DECIMALS,
      [],
      TOKEN_PROGRAM_ID
    );
    await assertError(sendAndConfirmTransaction(ctx.connection, new Transaction().add(ix), [ctx.investorKeypair]), SPL_ERR_ACCOUNT_FROZEN);

    // Thaw to keep the suite's shared investor account usable downstream.
    await ctx.program.methods
      .thawVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: ctx.investorVtoken,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();
  });

  it('cannot mint vTokens (via settlement) to a frozen account', async () => {
    // Spin up an isolated investor so we can freeze without polluting shared ctx.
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

    const stablecoinAmount = new BN(200_000_000);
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
    const proposalId = nextProposalId(ctx);
    const [proposalPda] = getProposalPda(ctx, investor.publicKey, proposalId);
    const { attestationWitness, preInstruction } = buildInvestmentAttestation({
      ctx,
      investor: investor.publicKey,
      amount: stablecoinAmount,
      requestId: proposalId,
    });

    await ctx.program.methods
      .createInvestmentProposal({ stablecoinAmount, proposalId, attestationWitness })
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
      .signers([investor])
      .rpc();

    // Freeze the investor's vToken account before settlement.
    await ctx.program.methods
      .freezeVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: investorVtoken,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    // Settlement (mint_to) must fail because destination is frozen.
    // Use the proper computed vtoken count so the on-chain tolerance check
    // passes and we actually reach the mint step where freeze fires.
    await assertError(
      ctx.program.methods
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
        .rpc(),
      SPL_ERR_ACCOUNT_FROZEN
    );
  });

  it('non-authority signer cannot freeze', async () => {
    const target = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    await assertError(
      ctx.program.methods
        .freezeVtokenAccount()
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.unauthorizedKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          targetVtoken: target,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.unauthorizedKeypair])
        .rpc(),
      'Unauthorized'
    );
  });

  it('non-authority signer cannot thaw', async () => {
    const target = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );
    await ctx.program.methods
      .freezeVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: target,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await assertError(
      ctx.program.methods
        .thawVtokenAccount()
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.unauthorizedKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          targetVtoken: target,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.unauthorizedKeypair])
        .rpc(),
      'Unauthorized'
    );
  });

  it('freeze rejects a non-vToken-mint account (ConstraintTokenMint)', async () => {
    // A stablecoin account is the wrong mint — must be rejected even though authority signs.
    await assertError(
      ctx.program.methods
        .freezeVtokenAccount()
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          targetVtoken: ctx.investorStablecoin,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc(),
      'ConstraintTokenMint'
    );
  });

  it('freeze of an already-frozen account fails (SPL Token rejects)', async () => {
    const target = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );
    await ctx.program.methods
      .freezeVtokenAccount()
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        targetVtoken: target,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    await assertError(
      ctx.program.methods
        .freezeVtokenAccount()
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          targetVtoken: target,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc()
    );
  });

  it('thaw of an unfrozen account fails (SPL Token rejects)', async () => {
    const target = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      ctx.investorKeypair.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    await assertError(
      ctx.program.methods
        .thawVtokenAccount()
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          targetVtoken: target,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([ctx.authorityKeypair])
        .rpc()
    );
  });
});

describe('vault whitelist enforcement', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  async function fundFresh(): Promise<Keypair> {
    const kp = Keypair.generate();
    const sig = await ctx.connection.requestAirdrop(kp.publicKey, 2e9);
    const latest = await ctx.connection.getLatestBlockhash();
    await ctx.connection.confirmTransaction({ signature: sig, ...latest });
    return kp;
  }

  it('authority can add and then remove an owner from the vToken whitelist', async () => {
    const stranger = await fundFresh();
    const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, stranger.publicKey);

    await ctx.program.methods
      .addToVtokenWhitelist(stranger.publicKey)
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        whitelistEntry,
        systemProgram: SystemProgram.programId,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    const entryBefore = await ctx.program.account.vaultWhitelistEntry.fetchNullable(whitelistEntry);
    expect(entryBefore).not.toBeNull();

    await ctx.program.methods
      .removeFromVtokenWhitelist(stranger.publicKey)
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
        vtokenMint: ctx.vtokenMint,
        whitelistEntry,
      })
      .signers([ctx.authorityKeypair])
      .rpc();

    const entryAfter = await ctx.program.account.vaultWhitelistEntry.fetchNullable(whitelistEntry);
    expect(entryAfter).toBeNull();
  });

  it('vTokens can flow to a non-whitelisted wallet via SPL transfer, but the recipient cannot redeem', async () => {
    // Whitelisted investor mints vTokens.
    await mintVTokensViaInvestment(ctx, ctx.investorVtoken, new BN(200_000_000));
    const investorBefore = await getAccount(ctx.connection, ctx.investorVtoken, undefined, TOKEN_PROGRAM_ID);
    expect(Number(investorBefore.amount)).toBeGreaterThan(0);

    // Stranger is never added to the whitelist.
    const stranger = await fundFresh();
    const strangerVtoken = await createAccount(
      ctx.connection,
      ctx.walletKeypair,
      ctx.vtokenMint,
      stranger.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    // Plain SPL transfer to the non-whitelisted wallet succeeds — whitelist is
    // enforced at the vault boundary, not on transfers (PROT-1173).
    const transferAmount = 5_000_000;
    const transferIx = createTransferCheckedInstruction(
      ctx.investorVtoken,
      ctx.vtokenMint,
      strangerVtoken,
      ctx.investorKeypair.publicKey,
      transferAmount,
      ctx.DECIMALS,
      [],
      TOKEN_PROGRAM_ID
    );
    await sendAndConfirmTransaction(ctx.connection, new Transaction().add(transferIx), [ctx.investorKeypair]);
    const strangerAfter = await getAccount(ctx.connection, strangerVtoken, undefined, TOKEN_PROGRAM_ID);
    expect(Number(strangerAfter.amount)).toBe(transferAmount);

    // Stranger holds vTokens but has no whitelist entry — redemption must fail.
    const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, stranger.publicKey);
    const proposalId = nextRedemptionId(ctx);
    const [redemptionPda] = getRedemptionPda(ctx, stranger.publicKey, proposalId);
    const { attestationWitness, preInstruction } = buildRedemptionAttestation({
      ctx,
      investor: stranger.publicKey,
      amount: new BN(transferAmount),
      requestId: proposalId,
    });

    await assertError(
      ctx.program.methods
        .createRedemptionProposal({
          vtokenAmount: new BN(transferAmount),
          proposalId,
          attestationWitness,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          proposal: redemptionPda,
          payer: stranger.publicKey,
          investor: stranger.publicKey,
          vtokenMint: ctx.vtokenMint,
          investorVtoken: strangerVtoken,
          vtokenVault: ctx.vtokenVault,
          stablecoinVault: ctx.stablecoinVault,
          whitelistEntry,
          instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .preInstructions([preInstruction])
        .signers([stranger])
        .rpc(),
      // Anchor's Account<T>::try_from short-circuits with AccountNotInitialized
      // for a missing PDA before the `owner = crate::ID @ NotWhitelisted`
      // constraint can fire. The security property still holds: the
      // non-whitelisted recipient cannot create a redemption proposal.
      'AccountNotInitialized'
    );
  });
});
