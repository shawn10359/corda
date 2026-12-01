import { describe, expect, it, beforeAll } from 'vitest';
import BN from 'bn.js';
import {
  assertError,
  buildInvestmentAttestation,
  getPriceOracleAccounts,
  getProposalPda,
  getTestContext,
  getVtokenPrice,
  hexStringToBytes,
  nextProposalId,
  updateVtokenPrice,
} from './setup';
import type { TestContext } from './setup';
import { Keypair, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import { createAccount, mintTo, TOKEN_PROGRAM_ID } from '../helpers/token-shim';
import { hex } from '@anchor-lang/core/dist/cjs/utils/bytes';

describe('Test price feed', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  it('price is set via update functions in test mode', async () => {
    const oldPrice = await getVtokenPrice(ctx);

    await updateVtokenPrice(ctx, new BN(2_000_000));

    const priceAfter = await getVtokenPrice(ctx);
    expect(priceAfter).toBe(2_000_000);

    // Restore
    await updateVtokenPrice(ctx, new BN(oldPrice));
  });

  it('cannot set price when not in test mode', async () => {
    // need to create an oracle wrapper that is not in test mode - this isn't exposed from the context
    const oracleWrapperId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [oracleWrapper] = PublicKey.findProgramAddressSync(
      [Buffer.from('oracle_wrapper'), oracleWrapperId.toArrayLike(Buffer, 'le', 8)],
      ctx.oracleWrapperProgram.programId
    );

    await ctx.oracleWrapperProgram.methods
      .initialize({
        oracleWrapperId,
        stalenessThresholdSeconds: 30,
        oracleType: { chainLink: {} },
        feedId: null,
      })
      .accountsPartial({
        oracleWrapper,
        payer: ctx.walletKeypair.publicKey,
        admin: ctx.oracleAdminKeypair.publicKey,
        priceFeed: ctx.vtokenFeedPda,
      })
      .signers([ctx.oracleAdminKeypair])
      .rpc();

    await assertError(
      ctx.oracleWrapperProgram.methods
        .updateTokenPrice(new BN(1_500_000))
        .accountsPartial({
          oracleWrapper,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed: ctx.vtokenFeedPda,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc(),
      'IllegalOperation'
    );

    await assertError(
      ctx.oracleWrapperProgram.methods
        .updateTokenPrice(new BN(1_500_000))
        .accountsPartial({
          oracleWrapper,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed: ctx.vtokenFeedPda,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc(),
      'IllegalOperation'
    );

    let orcaclePdaData = await ctx.oracleWrapperProgram.account.oracleWrapperConfig.fetch(oracleWrapper);
    expect(orcaclePdaData.priceFeed == ctx.vtokenFeedPda);
  });

  it('cannot set price when in pull cache mode', async () => {
    // need to create an oracle wrapper that is not in test mode - this isn't exposed from the context
    const oracleWrapperId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [oracleWrapper] = PublicKey.findProgramAddressSync(
      [Buffer.from('oracle_wrapper'), oracleWrapperId.toArrayLike(Buffer, 'le', 8)],
      ctx.oracleWrapperProgram.programId
    );

    const [priceFeed] = PublicKey.findProgramAddressSync(
      [Buffer.from('price'), oracleWrapperId.toArrayLike(Buffer, 'le', 8)],
      ctx.oracleWrapperProgram.programId
    );

    await ctx.oracleWrapperProgram.methods
      .initializePullCache({
        oracleWrapperId,
        stalenessThresholdSeconds: 30,
        oracleType: { chainLinkStreamCacheV3: {} },
        feedId: hexStringToBytes('0101010101010101010101010101010101010101010101010101010101010101'),
      })
      .accountsPartial({
        oracleWrapper,
        payer: ctx.walletKeypair.publicKey,
        admin: ctx.oracleAdminKeypair.publicKey,
        priceFeed,
      })
      .signers([ctx.oracleAdminKeypair])
      .rpc();

    await assertError(
      ctx.oracleWrapperProgram.methods
        .updateTokenPrice(new BN(1_500_000))
        .accountsPartial({
          oracleWrapper,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc(),
      'IllegalOperation'
    );

    let orcaclePdaData = await ctx.oracleWrapperProgram.account.oracleWrapperConfig.fetch(oracleWrapper);
    expect(orcaclePdaData.priceFeed == ctx.vtokenFeedPda);
  });

  it('staleness threshold cannot be set to 0 seconds', async () => {
    // need to create an oracle wrapper that is not in test mode - this isn't exposed from the context
    const oracleWrapperId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [oracleWrapper] = PublicKey.findProgramAddressSync(
      [Buffer.from('oracle_wrapper'), oracleWrapperId.toArrayLike(Buffer, 'le', 8)],
      ctx.oracleWrapperProgram.programId
    );

    // cannot create oracle wrapper with staleness threshold of 0 seconds
    await assertError(
      ctx.oracleWrapperProgram.methods
        .initialize({
          oracleWrapperId,
          stalenessThresholdSeconds: 0,
          oracleType: { chainLink: {} },
          feedId: null,
        })
        .accountsPartial({
          oracleWrapper,
          payer: ctx.walletKeypair.publicKey,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed: ctx.vtokenFeedPda,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc(),
      'StalenessThresholdCannotBeZero'
    );
  });

  it('pyth oracle requires 32 byte feed id', async () => {
    // need to create an oracle wrapper that is not in test mode - this isn't exposed from the context
    const oracleWrapperId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [oracleWrapper] = PublicKey.findProgramAddressSync(
      [Buffer.from('oracle_wrapper'), oracleWrapperId.toArrayLike(Buffer, 'le', 8)],
      ctx.oracleWrapperProgram.programId
    );

    // cannot create pyth oracle wrapper without feed id
    await assertError(
      ctx.oracleWrapperProgram.methods
        .initialize({
          oracleWrapperId,
          stalenessThresholdSeconds: 30,
          oracleType: { pyth: {} },
          feedId: null,
        })
        .accountsPartial({
          oracleWrapper,
          payer: ctx.walletKeypair.publicKey,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed: ctx.vtokenFeedPda,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc(),
      'FeedIdRequired'
    );

    // Cannot create a Pyth oracle wrapper with a 31-byte feed ID. Depending on
    // the client encoder, the fixed-size array may be rejected before sending
    // or by the program while deserializing the instruction.
    await assertError(
      ctx.oracleWrapperProgram.methods
        .initialize({
          oracleWrapperId,
          stalenessThresholdSeconds: 30,
          oracleType: { pyth: {} },
          feedId: hexStringToBytes('01010101010101010101010101010101010101010101010101010101010101'),
        })
        .accountsPartial({
          oracleWrapper,
          payer: ctx.walletKeypair.publicKey,
          admin: ctx.oracleAdminKeypair.publicKey,
          priceFeed: ctx.vtokenFeedPda,
        })
        .signers([ctx.oracleAdminKeypair])
        .rpc()
    );

    // can create with correct feed id
    await ctx.oracleWrapperProgram.methods
      .initialize({
        oracleWrapperId,
        stalenessThresholdSeconds: 30,
        oracleType: { pyth: {} },
        feedId: hexStringToBytes('0101010101010101010101010101010101010101010101010101010101010101'),
      })
      .accountsPartial({
        oracleWrapper,
        payer: ctx.walletKeypair.publicKey,
        admin: ctx.oracleAdminKeypair.publicKey,
        priceFeed: ctx.vtokenFeedPda,
      })
      .signers([ctx.oracleAdminKeypair])
      .rpc();

    const oraclePdaAfter = await ctx.oracleWrapperProgram.account.oracleWrapperConfig.fetch(oracleWrapper);
    expect(oraclePdaAfter.feedId).toEqual(new Array(32).fill(1));
  });
});
