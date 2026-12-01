import { expect, vi } from 'vitest';
import * as anchor from '@anchor-lang/core';
import { createAccount, createMint, mintTo, TOKEN_PROGRAM_ID } from '../helpers/token-shim';
import { AccountMeta, Keypair, LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import type { Vault } from '../../target/types/vault';
import vaultIdl from '../../target/idl/vault.json';
import type { OracleWrapper } from '../../target/types/oracle_wrapper';
import oracleIdl from '../../target/idl/oracle_wrapper.json';
import { programFromIdl, providerFromEnv } from '../helpers/anchorProgram';
import { COMPLIANCE_ATTESTATION_ACTION, createLocalComplianceAttestation } from '../helpers/complianceAttestation.js';

export { createLocalComplianceAttestation, COMPLIANCE_ATTESTATION_ACTION };

const VAULT_PROGRAM_ID = new PublicKey(vaultIdl.address);
const VAULT_WHITELIST_ENTRY_SEED = Buffer.from('vault_whitelist_entry');
const PROTOCOL_CONFIG_SEED = Buffer.from('protocol_config');
const BPF_LOADER_UPGRADEABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

export const PRICE_PRECISION = 1_000_000;

export function getProtocolConfigPda(programId: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync([PROTOCOL_CONFIG_SEED], programId);
  return pda;
}

/**
 * Idempotently bootstrap the singleton `ProtocolConfig`. Gated on-chain to the
 * program upgrade authority (the deploy payer under `anchor test`), so
 * `upgradeAuthority` must sign. This helper uses that same key as the payer
 * and `init_authority`, which is what every vault is initialized with before an
 * optional `set_authority` rotation. Safe to call from multiple parallel vitest
 * workers — the first wins and the rest observe the existing account.
 */
export async function ensureProtocolConfig(program: anchor.Program<Vault>, upgradeAuthority: Keypair): Promise<PublicKey> {
  const configPda = getProtocolConfigPda(program.programId);
  if (await program.account.protocolConfig.fetchNullable(configPda)) {
    return configPda;
  }

  const [programData] = PublicKey.findProgramAddressSync([program.programId.toBuffer()], BPF_LOADER_UPGRADEABLE);

  try {
    await program.methods
      .initializeProtocolConfig(upgradeAuthority.publicKey)
      .accountsPartial({
        config: configPda,
        payer: upgradeAuthority.publicKey,
        upgradeAuthority: upgradeAuthority.publicKey,
        program: program.programId,
        programData,
        systemProgram: SystemProgram.programId,
      })
      .signers([upgradeAuthority])
      .rpc();
  } catch (err) {
    // A concurrent worker may have created it between the fetch and here.
    if (!(await program.account.protocolConfig.fetchNullable(configPda))) {
      throw err;
    }
  }

  return configPda;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TestContext {
  provider: anchor.AnchorProvider;
  program: anchor.Program<Vault>;
  connection: anchor.web3.Connection;

  walletKeypair: Keypair;
  authorityKeypair: Keypair;
  stablecoinMintAuthorityKeypair: Keypair;
  oracleAdminKeypair: Keypair;
  feeTreasuryKeypair: Keypair;
  investorKeypair: Keypair;
  unauthorizedKeypair: Keypair;
  tokenizerKeypair: Keypair;
  complianceKeypair: Keypair;

  stablecoinMint: PublicKey;
  vtokenMint: PublicKey;

  stablecoinVault: PublicKey;
  vtokenVault: PublicKey;
  investorStablecoin: PublicKey;
  investorVtoken: PublicKey;
  tokenizerStablecoin: PublicKey;
  feeRecipient: PublicKey;
  complianceAuthority: PublicKey;

  vaultPda: PublicKey;
  vaultWhitelistEntry: PublicKey;

  proposalCounter: { value: number };
  redemptionCounter: { value: number };

  DECIMALS: number;
  MIN_INVESTMENT: BN;

  oracleWrapperProgram: anchor.Program<OracleWrapper>;
  vtokenPriceOraclePda: PublicKey;
  vtokenFeedPda: PublicKey;
  stablecoinPriceOraclePda: PublicKey;
  stablecoinFeedPda: PublicKey;
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let cachedCtx: TestContext | null = null;

export async function getTestContext(setVtokenOracleWrapper: boolean = true): Promise<TestContext> {
  if (cachedCtx && setVtokenOracleWrapper) return cachedCtx;

  const provider = providerFromEnv();
  const program = programFromIdl(vaultIdl as Vault, provider);
  const connection = provider.connection;
  const walletKeypair = (provider.wallet as anchor.Wallet).payer;
  const confirmOptions = {
    commitment: provider.opts.commitment ?? 'confirmed',
    preflightCommitment: provider.opts.preflightCommitment ?? provider.opts.commitment ?? 'confirmed',
  } as const;

  const authorityKeypair = Keypair.generate();
  const stablecoinMintAuthorityKeypair = Keypair.generate();
  // Signs only; Oracle Wrapper initialization is paid by the provider wallet.
  // Keep this admin unfunded so the test setup proves the roles are independent.
  const oracleAdminKeypair = Keypair.generate();
  // Owns the fee-recipient ATA. No signing role under any current flow, so
  // unfunded — never needs to pay rent or co-sign.
  const feeTreasuryKeypair = Keypair.generate();
  const investorKeypair = Keypair.generate();
  const unauthorizedKeypair = Keypair.generate();
  const tokenizerKeypair = Keypair.generate();
  const complianceKeypair = Keypair.generate();

  const DECIMALS = 6;
  const MIN_INVESTMENT = new BN(PRICE_PRECISION); // 1 stablecoin

  // Fund test keypairs.
  const lamportsPerKeypair = 10 * LAMPORTS_PER_SOL;
  const recipients = [authorityKeypair, investorKeypair, unauthorizedKeypair, tokenizerKeypair, complianceKeypair];

  const requiredLamports = lamportsPerKeypair * recipients.length + 2 * LAMPORTS_PER_SOL;
  const authorityBalance = await connection.getBalance(walletKeypair.publicKey, confirmOptions.commitment);

  if (authorityBalance < requiredLamports) {
    const topUp = requiredLamports - authorityBalance;
    const sig = await connection.requestAirdrop(walletKeypair.publicKey, topUp);
    const latestBlockhash = await connection.getLatestBlockhash();
    await connection.confirmTransaction({ signature: sig, ...latestBlockhash }, confirmOptions.commitment);
  }

  await sendAndConfirmTransaction(
    connection,
    new anchor.web3.Transaction().add(
      ...recipients.map((kp) =>
        SystemProgram.transfer({
          fromPubkey: walletKeypair.publicKey,
          toPubkey: kp.publicKey,
          lamports: lamportsPerKeypair,
        })
      )
    ),
    [walletKeypair],
    confirmOptions
  );

  // stablecoin test mint — legacy SPL Token (matches mainnet's main stablecoin mint).
  const stablecoinMint = await createMint(
    connection,
    walletKeypair,
    stablecoinMintAuthorityKeypair.publicKey,
    null,
    DECIMALS,
    undefined,
    confirmOptions,
    TOKEN_PROGRAM_ID
  );

  // Derive vault PDA (needed before creating vtoken mint with vault as authority).
  const vaultId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
  const [vaultPda] = PublicKey.findProgramAddressSync([Buffer.from('vault'), vaultId.toArrayLike(Buffer, 'le', 8)], program.programId);

  // vToken mint is plain legacy SPL Token; vault PDA is both mint authority
  // and freeze authority. The vault program exposes authority-gated
  // freeze_vtoken_account / thaw_vtoken_account instructions that sign the
  // SPL freeze CPI with the vault PDA seeds, so compliance can freeze any
  // holder regardless of whitelist status.
  const vtokenMint = await createMint(connection, walletKeypair, vaultPda, vaultPda, DECIMALS, undefined, confirmOptions, TOKEN_PROGRAM_ID);

  // Vault-owned token accounts.
  const stablecoinVault = await createAccount(connection, walletKeypair, stablecoinMint, vaultPda, Keypair.generate(), confirmOptions, TOKEN_PROGRAM_ID);
  const vtokenVault = await createAccount(connection, walletKeypair, vtokenMint, vaultPda, Keypair.generate(), confirmOptions, TOKEN_PROGRAM_ID);

  // Investor token accounts.
  const investorStablecoin = await createAccount(
    connection,
    walletKeypair,
    stablecoinMint,
    investorKeypair.publicKey,
    Keypair.generate(),
    confirmOptions,
    TOKEN_PROGRAM_ID
  );
  const investorVtoken = await createAccount(
    connection,
    walletKeypair,
    vtokenMint,
    investorKeypair.publicKey,
    Keypair.generate(),
    confirmOptions,
    TOKEN_PROGRAM_ID
  );

  // Tokenizer stablecoin account.
  const tokenizerStablecoin = await createAccount(
    connection,
    walletKeypair,
    stablecoinMint,
    tokenizerKeypair.publicKey,
    Keypair.generate(),
    confirmOptions,
    TOKEN_PROGRAM_ID
  );

  // Fee recipient stablecoin account.
  const feeRecipient = await createAccount(
    connection,
    walletKeypair,
    stablecoinMint,
    feeTreasuryKeypair.publicKey,
    Keypair.generate(),
    confirmOptions,
    TOKEN_PROGRAM_ID
  );

  // Initialize test oracle
  let {
    oracleProgram,
    oraclePda: vTokenOraclePda,
    tokenFeedPda: vtokenFeedPda,
  } = setVtokenOracleWrapper
    ? await initializeTokenOracle({ provider, admin: oracleAdminKeypair })
    : {
        oracleProgram: programFromIdl(oracleIdl as OracleWrapper, provider),
        oraclePda: PublicKey.default,
        tokenFeedPda: PublicKey.default,
      };

  let {
    oracleProgram: _,
    oraclePda: stablecoinOraclePda,
    tokenFeedPda: stablecoinFeedPda,
  } = setVtokenOracleWrapper
    ? await initializeTokenOracle({ provider, admin: oracleAdminKeypair })
    : {
        oracleProgram: programFromIdl(oracleIdl as OracleWrapper, provider),
        oraclePda: PublicKey.default,
        tokenFeedPda: PublicKey.default,
      };

  // Bootstrap the singleton protocol config (init_authority = payer) so the
  // payer is allowed to initialize vaults.
  const configPda = await ensureProtocolConfig(program, walletKeypair);

  // Initialize vault under the bootstrap payer. Both stablecoin and vToken are legacy
  // SPL Token, so the vault's `Interface<TokenInterface>` token_program is just
  // TOKEN_PROGRAM_ID.
  await program.methods
    .initializeVault({
      vaultId: vaultId,
      complianceAuthority: complianceKeypair.publicKey,
      minInvestment: MIN_INVESTMENT,
      entryFeeBps: 200,
      exitFeeBps: 200,
      priceToleranceBps: 1_000, // 10% (protocol max) — wide enough that tests don't trip on price drift
      // Default configs mark the vault as having no oracle wired.
      vtokenOracleWrapperConfig: setVtokenOracleWrapper ? vTokenOraclePda : PublicKey.default,
      vtokenFeed: vtokenFeedPda,
      stablecoinOracleWrapperConfig: setVtokenOracleWrapper ? stablecoinOraclePda : PublicKey.default,
      stablecoinFeed: stablecoinFeedPda,
    })
    .accountsPartial({
      vault: vaultPda,
      payer: walletKeypair.publicKey,
      authority: walletKeypair.publicKey,
      config: configPda,
      stablecoinMint,
      vtokenMint,
      stablecoinVault,
      vtokenVault,
      feeRecipient,
      offrampDestination: tokenizerStablecoin,
      vtokenOracleConfig: setVtokenOracleWrapper ? vTokenOraclePda : PublicKey.default,
      stablecoinOracleConfig: setVtokenOracleWrapper ? stablecoinOraclePda : PublicKey.default,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  // Rotate the vault authority from the bootstrap payer to the per-test
  // authority keypair that the rest of the suite drives privileged ops with,
  // then open the vault in the same transaction since `initializeVault` creates it paused.
  const openVaultIx = await program.methods
    .resume({ deposits: true, redemptions: true })
    .accountsPartial({
      vault: vaultPda,
      authority: authorityKeypair.publicKey,
    })
    .instruction();

  await program.methods
    .setAuthority()
    .accountsPartial({
      vault: vaultPda,
      authority: walletKeypair.publicKey,
      newAuthority: authorityKeypair.publicKey,
    })
    .postInstructions([openVaultIx])
    .signers([authorityKeypair])
    .rpc();

  // Create the vault's fee-escrow PDA (separate from initializeVault; required
  // before any deposit). feeEscrow is auto-derived by Anchor from its seeds.
  await program.methods
    .initializeFeeEscrow()
    .accountsPartial({
      vault: vaultPda,
      payer: authorityKeypair.publicKey,
      stablecoinMint,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .signers([authorityKeypair])
    .rpc();

  // Whitelist the investor for this vault's vToken.
  const [vaultWhitelistEntry] = getVaultWhitelistEntryPda(vtokenMint, investorKeypair.publicKey);
  await program.methods
    .addToVtokenWhitelist(investorKeypair.publicKey)
    .accountsPartial({
      vault: vaultPda,
      authority: authorityKeypair.publicKey,
      vtokenMint,
      whitelistEntry: vaultWhitelistEntry,
      systemProgram: SystemProgram.programId,
    })
    .signers([authorityKeypair])
    .rpc();

  const ctx = {
    provider,
    program,
    connection,
    walletKeypair,
    authorityKeypair,
    stablecoinMintAuthorityKeypair,
    oracleAdminKeypair,
    feeTreasuryKeypair,
    investorKeypair,
    unauthorizedKeypair,
    tokenizerKeypair,
    complianceKeypair,
    stablecoinMint,
    vtokenMint,
    stablecoinVault,
    vtokenVault,
    investorStablecoin,
    investorVtoken,
    tokenizerStablecoin,
    feeRecipient,
    complianceAuthority: complianceKeypair.publicKey,
    vaultPda,
    vaultWhitelistEntry,
    proposalCounter: { value: 0 },
    redemptionCounter: { value: 0 },
    DECIMALS,
    MIN_INVESTMENT,
    oracleWrapperProgram: oracleProgram,
    vtokenPriceOraclePda: vTokenOraclePda,
    vtokenFeedPda,
    stablecoinPriceOraclePda: stablecoinOraclePda,
    stablecoinFeedPda,
  };
  if (setVtokenOracleWrapper) {
    cachedCtx = ctx;
  }

  return ctx;
}

export async function initializeTokenOracle(params: { provider: anchor.AnchorProvider; admin: Keypair }) {
  const payer = (params.provider.wallet as anchor.Wallet).payer;
  const oracleId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
  let program = programFromIdl(oracleIdl as OracleWrapper, params.provider);

  const [oraclePda] = PublicKey.findProgramAddressSync([Buffer.from('oracle_wrapper'), oracleId.toArrayLike(Buffer, 'le', 8)], program.programId);

  const [tokenFeedPda] = PublicKey.findProgramAddressSync([Buffer.from('price'), oracleId.toArrayLike(Buffer, 'le', 8)], program.programId);

  await program.methods
    .initializeLocalMode({
      oracleWrapperId: oracleId,
      stalenessThresholdSeconds: 3600, // set to 1h (longer than any test)
    })
    .accountsPartial({
      oracleWrapper: oraclePda,
      payer: payer.publicKey,
      admin: params.admin.publicKey,
      priceFeed: tokenFeedPda,
    })
    .signers([params.admin])
    .rpc();

  return { oracleProgram: program, oraclePda, tokenFeedPda };
}

export function hexStringToBytes(hexString: string) {
  if (hexString.length % 2 !== 0) {
    throw 'Must have an even number of hex digits to convert to bytes';
  }
  let bytes = [];
  for (let c = 0; c < hexString.length; c += 2) {
    bytes.push(parseInt(hexString.substring(c, c + 2), 16));
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Price helpers
// ---------------------------------------------------------------------------

export async function updateVtokenPrice(ctx: TestContext, price: BN): Promise<anchor.web3.TransactionSignature> {
  return await ctx.oracleWrapperProgram.methods
    .updateTokenPrice(price)
    .accountsPartial({
      oracleWrapper: ctx.vtokenPriceOraclePda,
      admin: ctx.oracleAdminKeypair.publicKey,
      priceFeed: ctx.vtokenFeedPda,
    })
    .signers([ctx.oracleAdminKeypair])
    .rpc();
}

export async function updateStablecoinPrice(ctx: TestContext, price: BN): Promise<anchor.web3.TransactionSignature> {
  return await ctx.oracleWrapperProgram.methods
    .updateTokenPrice(price)
    .accountsPartial({
      oracleWrapper: ctx.stablecoinPriceOraclePda,
      admin: ctx.oracleAdminKeypair.publicKey,
      priceFeed: ctx.stablecoinFeedPda,
    })
    .signers([ctx.oracleAdminKeypair])
    .rpc();
}

export async function getStablecoinPrice(ctx: TestContext): Promise<number> {
  return (await ctx.oracleWrapperProgram.account.priceFeed.fetch(ctx.stablecoinFeedPda)).price.toNumber();
}

export async function getVtokenPrice(ctx: TestContext): Promise<number> {
  return (await ctx.oracleWrapperProgram.account.priceFeed.fetch(ctx.vtokenFeedPda)).price.toNumber();
}

/**
 * Mirror of the on-chain pre-input allocation math: derive `investor_vtokens`
 * from the vault's current oracle price and configured entry fee, the way
 * `settle_investment` used to compute it internally. Tests call this so the
 * caller-supplied `investor_vtokens` argument matches the old behavior.
 */
export async function computeSettlementVtokens(ctx: TestContext, stablecoinAmount: BN): Promise<BN> {
  const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
  const price = await getVtokenPrice(ctx);
  const stablecoinPrice = await getStablecoinPrice(ctx);
  const entryFeeBps = Number(vault.entryFeeBps);
  const usdAmount = stablecoinAmount.mul(new BN(stablecoinPrice)).div(new BN(PRICE_PRECISION));
  const fee = usdAmount.muln(entryFeeBps).divn(10_000);
  const net = usdAmount.sub(fee);
  return net.mul(new BN(PRICE_PRECISION)).div(new BN(price));
}

/**
 * Mirror of the on-chain pre-input math for redemptions: gross stablecoin =
 * vtokens × price / PRICE_PRECISION. Used as the `gross_stablecoin` argument so
 * tests stay equivalent to the old price-driven settlement.
 */
export async function computeRedemptionGrossStablecoin(ctx: TestContext, vtokenAmount: BN): Promise<BN> {
  const price = await getVtokenPrice(ctx);
  return vtokenAmount.mul(new BN(price)).div(new BN(PRICE_PRECISION));
}

export function getPriceOracleAccounts(ctx: TestContext): AccountMeta[] {
  const keys = [ctx.oracleWrapperProgram.programId, ctx.vtokenPriceOraclePda, ctx.vtokenFeedPda, ctx.stablecoinPriceOraclePda, ctx.stablecoinFeedPda];
  return keys.map((k) => ({ pubkey: k, isSigner: false, isWritable: false }));
}

export function buildInvestmentAttestation(params: {
  ctx: TestContext;
  investor: PublicKey;
  amount: BN | number | bigint;
  requestId: BN | number | bigint;
  expiresInSeconds?: number;
  nonce?: Uint8Array | Buffer;
}) {
  return createLocalComplianceAttestation({
    signerKeypair: params.ctx.complianceKeypair,
    programId: params.ctx.program.programId,
    vault: params.ctx.vaultPda,
    investor: params.investor,
    action: COMPLIANCE_ATTESTATION_ACTION.INVESTMENT,
    amount: params.amount,
    requestId: params.requestId,
    expiresInSeconds: params.expiresInSeconds,
    nonce: params.nonce,
  });
}

export function buildRedemptionAttestation(params: {
  ctx: TestContext;
  investor: PublicKey;
  amount: BN | number | bigint;
  requestId: BN | number | bigint;
  expiresInSeconds?: number;
  nonce?: Uint8Array | Buffer;
}) {
  return createLocalComplianceAttestation({
    signerKeypair: params.ctx.complianceKeypair,
    programId: params.ctx.program.programId,
    vault: params.ctx.vaultPda,
    investor: params.investor,
    action: COMPLIANCE_ATTESTATION_ACTION.REDEMPTION,
    amount: params.amount,
    requestId: params.requestId,
    expiresInSeconds: params.expiresInSeconds,
    nonce: params.nonce,
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function assertError(promise: Promise<any>, errorName?: string): Promise<void> {
  let success = false;
  try {
    await promise;
    success = true;
  } catch (err: any) {
    if (errorName) {
      expect(err.toString()).toContain(errorName);
    }
  }
  expect(success, `Expected transaction to fail${errorName ? ` with ${errorName}` : ''}`).toBe(false);
}

/**
 * Decodes the vault program's events from a confirmed transaction's logs and
 * returns the payload of the first one named `name`. Event names and their
 * fields are camelCase here, since `Program` camelCases the IDL it is built
 * from.
 */
export async function fetchVaultEvent(ctx: TestContext, signature: string, name: string): Promise<any> {
  // A busy validator can report a signature as confirmed before getTransaction can return it.
  const tx = await vi.waitFor(
    async () => {
      const tx = await ctx.connection.getTransaction(signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 1,
      });
      if (!tx) throw new Error(`Transaction ${signature} is not readable yet`);
      return tx;
    },
    { timeout: 10_000, interval: 200 }
  );
  const parser = new anchor.EventParser(ctx.program.programId, ctx.program.coder);
  const events = [...parser.parseLogs(tx.meta?.logMessages ?? [])];
  const match = events.find((event) => event.name === name);
  expect(match, `Expected a ${name} event, got: ${events.map((e) => e.name).join(', ') || 'none'}`).toBeDefined();
  return match!.data;
}

export function getProposalPda(ctx: TestContext, investor: PublicKey, proposalId: BN): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('investment_proposal'), ctx.vaultPda.toBuffer(), investor.toBuffer(), proposalId.toArrayLike(Buffer, 'le', 8)],
    ctx.program.programId
  );
}

export function getRedemptionPda(ctx: TestContext, investor: PublicKey, proposalId: BN): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('redemption_proposal'), ctx.vaultPda.toBuffer(), investor.toBuffer(), proposalId.toArrayLike(Buffer, 'le', 8)],
    ctx.program.programId
  );
}

export function getVaultWhitelistEntryPda(vtokenMint: PublicKey, owner: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([VAULT_WHITELIST_ENTRY_SEED, vtokenMint.toBuffer(), owner.toBuffer()], VAULT_PROGRAM_ID);
}

export function nextProposalId(ctx: TestContext): BN {
  return new BN(++ctx.proposalCounter.value);
}

export function nextRedemptionId(ctx: TestContext): BN {
  return new BN(++ctx.redemptionCounter.value);
}

export async function createProposal(ctx: TestContext, proposalId: BN, stablecoinAmount?: BN): Promise<{ proposalPda: PublicKey }> {
  const amount = stablecoinAmount ?? new BN(200_000_000); // 200 stablecoin, above threshold
  const { attestationWitness, preInstruction } = buildInvestmentAttestation({
    ctx,
    investor: ctx.investorKeypair.publicKey,
    amount,
    requestId: proposalId,
  });

  const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);

  // Mint stablecoin to investor so they can create the proposal.
  await mintTo(
    ctx.connection,
    ctx.walletKeypair,
    ctx.stablecoinMint,
    ctx.investorStablecoin,
    ctx.stablecoinMintAuthorityKeypair,
    amount.toNumber(),
    undefined,
    undefined,
    TOKEN_PROGRAM_ID
  );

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
    .signers([ctx.investorKeypair])
    .rpc();

  return { proposalPda };
}

export async function mintVTokensViaInvestment(ctx: TestContext, investorVtokenAccount: PublicKey, stablecoinAmount: BN): Promise<void> {
  // Ensure deposits are not paused.
  const vaultAccount = await ctx.program.account.vault.fetch(ctx.vaultPda);
  if (vaultAccount.depositsPaused) {
    await ctx.program.methods
      .resume({ deposits: true, redemptions: false })
      .accountsPartial({
        vault: ctx.vaultPda,
        authority: ctx.authorityKeypair.publicKey,
      })
      .signers([ctx.authorityKeypair])
      .rpc();
  }

  const proposalId = nextProposalId(ctx);
  const { proposalPda } = await createProposal(ctx, proposalId, stablecoinAmount);

  const investorVtokens = await computeSettlementVtokens(ctx, stablecoinAmount);

  await ctx.program.methods
    .settleInvestment(investorVtokens)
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
}
/** Compute how much stablecoin is needed to mint approximately `vtokenAmount` vTokens. */
export async function getStablecoinForVtokens(ctx: TestContext, vtokenAmount: BN): Promise<BN> {
  const price = await getVtokenPrice(ctx);
  const requiredStablecoin = Math.ceil(((vtokenAmount.toNumber() * price) / PRICE_PRECISION) * 3);
  return BN.max(new BN(requiredStablecoin), ctx.MIN_INVESTMENT);
}

export async function createRedemptionProposal(
  ctx: TestContext,
  proposalId: BN,
  vtokenAmount?: BN
): Promise<{ redemptionPda: PublicKey; investorVtokenAccount: PublicKey }> {
  const amount = vtokenAmount ?? new BN(100_000_000); // 100 vTokens
  const { attestationWitness, preInstruction } = buildRedemptionAttestation({
    ctx,
    investor: ctx.investorKeypair.publicKey,
    amount,
    requestId: proposalId,
  });
  const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
  const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);

  // Fresh vToken account per redemption proposal so we can isolate balances.
  const investorVtokenAccount = await createAccount(
    ctx.connection,
    ctx.walletKeypair,
    ctx.vtokenMint,
    ctx.investorKeypair.publicKey,
    Keypair.generate(),
    undefined,
    TOKEN_PROGRAM_ID
  );

  // Read authority-provided vToken price to determine how much stablecoin to invest.
  const vtokenPrice = await getVtokenPrice(ctx);
  // We need `amount` vTokens. At current price, that costs amount * price / 1e6 stablecoin.
  // Use 3x margin to account for fee accrual and price changes during settlement.
  const requiredStablecoin = Math.ceil(((amount.toNumber() * vtokenPrice) / PRICE_PRECISION) * 3);
  const investmentAmount = BN.max(new BN(requiredStablecoin), ctx.MIN_INVESTMENT);
  await mintVTokensViaInvestment(ctx, investorVtokenAccount, investmentAmount);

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

  return { redemptionPda, investorVtokenAccount };
}
