import { describe, expect, it, beforeAll } from 'vitest';
import * as anchor from '@anchor-lang/core';
import { TOKEN_PROGRAM_ID, createAccount, createMint } from '../helpers/token-shim';
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import BN from 'bn.js';

import { initializeTokenOracle, assertError, ensureProtocolConfig } from './setup';
import type { Vault } from '../../target/types/vault';
import vaultIdl from '../../target/idl/vault.json';
import { programFromIdl, providerFromEnv } from '../helpers/anchorProgram';

// HAL-08 / FIND-004: initialize_vault must validate that the oracle config
// accounts are real OracleWrapper accounts (owned by the oracle program)
// configured for the vault's feeds, and that the stablecoin mint has 6 decimals.
// The oracle program itself is not caller-supplied — it is pinned to the
// compile-time `oracle_wrapper::ID` — so there is no program id to validate.
describe('vault init parameter/account validation (HAL-08 / FIND-004)', () => {
  const DECIMALS = 6;
  const MIN_INVESTMENT = new BN(1_000_000);

  let provider: ReturnType<typeof providerFromEnv>;
  let program: anchor.Program<Vault>;
  let connection: anchor.web3.Connection;
  let initAuthority: Keypair;
  let configPda: PublicKey;

  // Shared, reusable across cases (init does not consume them).
  let stablecoinMint: PublicKey; // valid: 6 decimals
  let stablecoinMint9: PublicKey; // invalid: 9 decimals
  let vtokenOraclePda: PublicKey;
  let vtokenFeedPda: PublicKey;
  let stablecoinOraclePda: PublicKey;
  let stablecoinFeedPda: PublicKey;

  beforeAll(async () => {
    provider = providerFromEnv();
    program = programFromIdl(vaultIdl as Vault, provider);
    connection = provider.connection;
    initAuthority = (provider.wallet as anchor.Wallet).payer;

    // The deploy payer is also the program upgrade authority, so it is the
    // init_authority the bootstrapped protocol config pins and `initialize_vault`
    // checks via `config.init_authority == authority`.
    configPda = await ensureProtocolConfig(program, initAuthority);

    stablecoinMint = await createMint(connection, initAuthority, initAuthority.publicKey, null, DECIMALS, undefined, undefined, TOKEN_PROGRAM_ID);
    stablecoinMint9 = await createMint(connection, initAuthority, initAuthority.publicKey, null, 9, undefined, undefined, TOKEN_PROGRAM_ID);

    const vt = await initializeTokenOracle({ provider, admin: initAuthority });
    vtokenOraclePda = vt.oraclePda;
    vtokenFeedPda = vt.tokenFeedPda;

    const us = await initializeTokenOracle({ provider, admin: initAuthority });
    stablecoinOraclePda = us.oraclePda;
    stablecoinFeedPda = us.tokenFeedPda;
  });

  // Build a fresh vault (unique id + its own vToken mint and token accounts)
  // with fully-valid init params + accounts, so each test can tweak exactly
  // one thing and observe the rejection.
  async function freshVault(stablecoinMintForVault: PublicKey = stablecoinMint, vtokenDecimals: number = DECIMALS) {
    const vaultId = new BN(Keypair.generate().publicKey.toBuffer().slice(0, 8), 'le');
    const [vaultPda] = PublicKey.findProgramAddressSync([Buffer.from('vault'), vaultId.toArrayLike(Buffer, 'le', 8)], program.programId);
    const vtokenMint = await createMint(connection, initAuthority, vaultPda, vaultPda, vtokenDecimals, undefined, undefined, TOKEN_PROGRAM_ID);
    const stablecoinVault = await createAccount(connection, initAuthority, stablecoinMintForVault, vaultPda, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);
    const vtokenVault = await createAccount(connection, initAuthority, vtokenMint, vaultPda, Keypair.generate(), undefined, TOKEN_PROGRAM_ID);
    const feeRecipient = await createAccount(
      connection,
      initAuthority,
      stablecoinMintForVault,
      initAuthority.publicKey,
      Keypair.generate(),
      undefined,
      TOKEN_PROGRAM_ID
    );

    const params = {
      vaultId,
      complianceAuthority: Keypair.generate().publicKey,
      minInvestment: MIN_INVESTMENT,
      entryFeeBps: 200,
      exitFeeBps: 200,
      priceToleranceBps: 1_000, // 10% (protocol max) — main tightened the cap
      vtokenOracleWrapperConfig: vtokenOraclePda,
      vtokenFeed: vtokenFeedPda,
      stablecoinOracleWrapperConfig: stablecoinOraclePda,
      stablecoinFeed: stablecoinFeedPda,
    };
    const accounts = {
      vault: vaultPda,
      payer: initAuthority.publicKey,
      authority: initAuthority.publicKey,
      config: configPda,
      stablecoinMint: stablecoinMintForVault,
      vtokenMint,
      stablecoinVault,
      vtokenVault,
      feeRecipient,
      offrampDestination: feeRecipient,
      vtokenOracleConfig: vtokenOraclePda,
      stablecoinOracleConfig: stablecoinOraclePda,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
    return { vaultPda, params, accounts };
  }

  it('initializes a vault with valid oracle wiring and a 6-decimal stablecoin mint', async () => {
    const { vaultPda, params, accounts } = await freshVault();
    await program.methods.initializeVault(params).accountsPartial(accounts).rpc();

    const vault = await program.account.vault.fetch(vaultPda);
    expect(vault.vtokenOracleWrapperConfig.toBase58()).toBe(vtokenOraclePda.toBase58());
    expect(vault.stablecoinOracleWrapperConfig.toBase58()).toBe(stablecoinOraclePda.toBase58());
  });

  // Here rather than in 01-config.test.ts because these need a vault nobody has
  // touched, and this file's `freshVault` is the only such factory in the suite.
  describe('initial pause state', () => {
    it('creates the vault paused', async () => {
      const { vaultPda, params, accounts } = await freshVault();
      await program.methods.initializeVault(params).accountsPartial(accounts).rpc();

      const vault = await program.account.vault.fetch(vaultPda);
      expect(vault.depositsPaused).toBe(1);
      expect(vault.redemptionsPaused).toBe(1);
    });

    it('opens with resume, signed by vault.authority', async () => {
      const { vaultPda, params, accounts } = await freshVault();
      await program.methods.initializeVault(params).accountsPartial(accounts).rpc();

      // Rotate the authority off the init authority first, so the key that opens
      // the vault holds nothing but `vault.authority` — the only thing `resume`
      // gates on, and in a real deployment an rbac PDA rather than this key.
      const vaultAuthority = Keypair.generate();
      await program.methods
        .setAuthority()
        .accountsPartial({
          vault: vaultPda,
          authority: initAuthority.publicKey,
          newAuthority: vaultAuthority.publicKey,
        })
        .signers([vaultAuthority])
        .rpc();

      await program.methods
        .resume({ deposits: true, redemptions: true })
        .accountsPartial({ vault: vaultPda, authority: vaultAuthority.publicKey })
        .signers([vaultAuthority])
        .rpc();

      const vault = await program.account.vault.fetch(vaultPda);
      expect(vault.depositsPaused).toBe(0);
      expect(vault.redemptionsPaused).toBe(0);
    });
  });

  it('rejects wiring only one side of the oracle pair', async () => {
    const { params, accounts } = await freshVault();
    // Pricing always needs both configs, so a half-wired vault is rejected
    // rather than silently storing an unvalidated stablecoin config.
    await assertError(
      program.methods
        .initializeVault({ ...params, vtokenOracleWrapperConfig: PublicKey.default })
        .accountsPartial({ ...accounts, vtokenOracleConfig: PublicKey.default })
        .rpc(),
      'AccountOwnedByWrongProgram.'
    );
  });

  it('rejects an oracle config account not owned by the oracle program', async () => {
    const { params, accounts } = await freshVault();
    // The stablecoin mint is a real account owned by the token program, not the
    // oracle program — a stand-in for any non-oracle-owned account.
    await assertError(
      program.methods
        .initializeVault({ ...params, vtokenOracleWrapperConfig: stablecoinMint })
        .accountsPartial({ ...accounts, vtokenOracleConfig: stablecoinMint })
        .rpc(),
      'AccountOwnedByWrongProgram.'
    );
  });

  it("rejects an oracle config whose feed does not match the vault's feed", async () => {
    const { params, accounts } = await freshVault();
    // A valid oracle config, but the vault's declared feed points elsewhere.
    await assertError(
      program.methods
        .initializeVault({ ...params, vtokenFeed: Keypair.generate().publicKey })
        .accountsPartial(accounts)
        .rpc(),
      'InvalidOracleConfig'
    );
  });

  it('rejects a stablecoin mint that does not have 6 decimals', async () => {
    const { params, accounts } = await freshVault(stablecoinMint9);
    await assertError(program.methods.initializeVault(params).accountsPartial(accounts).rpc(), 'InvalidStablecoinMintDecimals');
  });

  it('rejects a vToken mint that does not have 6 decimals', async () => {
    // The conversion helpers scale only by PRICE_PRECISION, so a 9-decimal
    // vToken mint would under-issue shares by 1000x on every settlement.
    const { params, accounts } = await freshVault(stablecoinMint, 9);
    await assertError(program.methods.initializeVault(params).accountsPartial(accounts).rpc(), 'InvalidVtokenMintDecimals');
  });
});
