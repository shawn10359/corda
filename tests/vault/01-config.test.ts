import { describe, expect, it, beforeAll } from 'vitest';
import { TOKEN_PROGRAM_ID } from '../helpers/token-shim';
import { Keypair, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import BN from 'bn.js';
import {
  getTestContext,
  assertError,
  buildInvestmentAttestation,
  buildRedemptionAttestation,
  createProposal,
  createRedemptionProposal,
  getProposalPda,
  getRedemptionPda,
  getVaultWhitelistEntryPda,
  nextProposalId,
  nextRedemptionId,
  initializeTokenOracle,
} from './setup';
import type { TestContext } from './setup';

describe('vault authority', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await getTestContext();
  });

  // ============================================================
  // Authority: initialize_vault
  // ============================================================

  describe('initialize_vault', () => {
    it('initializes the vault with correct parameters', async () => {
      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);

      expect(vault.authority.toBase58()).toBe(ctx.authorityKeypair.publicKey.toBase58());
      expect(vault.stablecoinMint.toBase58()).toBe(ctx.stablecoinMint.toBase58());
      expect(vault.vtokenMint.toBase58()).toBe(ctx.vtokenMint.toBase58());
      expect(vault.stablecoinVault.toBase58()).toBe(ctx.stablecoinVault.toBase58());
      expect(vault.vtokenVault.toBase58()).toBe(ctx.vtokenVault.toBase58());
      expect(vault.pendingDepositStablecoin.toNumber()).toBe(0);
      expect(vault.vtokenToRedeem.toNumber()).toBe(0);
      expect(vault.minInvestment.toNumber()).toBe(ctx.MIN_INVESTMENT.toNumber());
      expect(vault.depositsPaused).toBe(0);
      expect(vault.redemptionsPaused).toBe(0);
      expect(vault.emergencyStop).toBe(0);
      expect(vault.lastInboundAt.toNumber()).toBe(0);
      expect(vault.lastInboundVolumeStablecoin.toNumber()).toBe(0);
      expect(vault.lastOutboundAt.toNumber()).toBe(0);
      expect(vault.lastOutboundVolumeStablecoin.toNumber()).toBe(0);
      expect(vault.outstandingInboundVolumeStablecoin.toNumber()).toBe(0);
      expect(vault.outstandingInboundTxCount.toNumber()).toBe(0);
      expect(vault.outstandingOutboundVolumeStablecoin.toNumber()).toBe(0);
      expect(vault.outstandingOutboundTxCount.toNumber()).toBe(0);
    });
  });

  // ============================================================
  // Authority: update_vault_config
  // ============================================================

  describe('update_vault_config', () => {
    it('updates min_investment', async () => {
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: new BN(5_000_000),
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: null,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: null,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.minInvestment.toNumber()).toBe(5_000_000);

      // Restore
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: ctx.MIN_INVESTMENT,
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: null,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: null,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('rejects non-authority caller', async () => {
      await assertError(
        ctx.program.methods
          .updateVaultConfig({
            complianceAuthority: null,
            minInvestment: null,
            entryFeeBps: null,
            exitFeeBps: null,
            priceToleranceBps: null,
            oracleWrapper: null,
          })
          .accountsPartial({
            vault: ctx.vaultPda,
            authority: ctx.unauthorizedKeypair.publicKey,
            feeRecipient: null,
            offrampDestination: null,
            oracleWrapperConfig: null,
          })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('update vtoken oracle wrapper', async () => {
      let { oracleProgram: _, oraclePda, tokenFeedPda } = await initializeTokenOracle({ provider: ctx.provider, admin: ctx.oracleAdminKeypair });
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: null,
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: {
            oracleWrapperConfig: oraclePda,
            priceFeed: tokenFeedPda,
            assetType: { vToken: {} },
          },
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: oraclePda,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      // reset to original value so other tests can pass
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: null,
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: {
            oracleWrapperConfig: ctx.vtokenPriceOraclePda,
            priceFeed: ctx.vtokenFeedPda,
            assetType: { vToken: {} },
          },
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: ctx.vtokenPriceOraclePda,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it("update vtoken oracle wrapper rejected if account doesn't match", async () => {
      let { oracleProgram: _, oraclePda, tokenFeedPda } = await initializeTokenOracle({ provider: ctx.provider, admin: ctx.oracleAdminKeypair });
      await assertError(
        ctx.program.methods
          .updateVaultConfig({
            complianceAuthority: null,
            minInvestment: null,
            entryFeeBps: null,
            exitFeeBps: null,
            priceToleranceBps: null,
            oracleWrapper: {
              oracleWrapperConfig: Keypair.generate().publicKey,
              priceFeed: tokenFeedPda,
              assetType: { vToken: {} },
            },
          })
          .accountsPartial({
            vault: ctx.vaultPda,
            authority: ctx.authorityKeypair.publicKey,
            feeRecipient: null,
            offrampDestination: null,
            oracleWrapperConfig: oraclePda,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'InvalidOracleConfig'
      );
    });

    it("update vtoken oracle wrapper rejected if price_feed doesn't match", async () => {
      let { oracleProgram: _, oraclePda, tokenFeedPda } = await initializeTokenOracle({ provider: ctx.provider, admin: ctx.oracleAdminKeypair });
      await assertError(
        ctx.program.methods
          .updateVaultConfig({
            complianceAuthority: null,
            minInvestment: null,
            entryFeeBps: null,
            exitFeeBps: null,
            priceToleranceBps: null,
            oracleWrapper: {
              oracleWrapperConfig: oraclePda,
              priceFeed: Keypair.generate().publicKey,
              assetType: { vToken: {} },
            },
          })
          .accountsPartial({
            vault: ctx.vaultPda,
            authority: ctx.authorityKeypair.publicKey,
            feeRecipient: null,
            offrampDestination: null,
            oracleWrapperConfig: oraclePda,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'InvalidOracleConfig'
      );
    });

    it('update vtoken oracle wrapper rejected account not set', async () => {
      let { oracleProgram: _, oraclePda, tokenFeedPda } = await initializeTokenOracle({ provider: ctx.provider, admin: ctx.oracleAdminKeypair });
      await assertError(
        ctx.program.methods
          .updateVaultConfig({
            complianceAuthority: null,
            minInvestment: null,
            entryFeeBps: null,
            exitFeeBps: null,
            priceToleranceBps: null,
            oracleWrapper: {
              oracleWrapperConfig: oraclePda,
              priceFeed: tokenFeedPda,
              assetType: { vToken: {} },
            },
          })
          .accountsPartial({
            vault: ctx.vaultPda,
            authority: ctx.authorityKeypair.publicKey,
            feeRecipient: null,
            offrampDestination: null,
            oracleWrapperConfig: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'InvalidOracleConfig'
      );
    });
  });

  // ============================================================
  // Authority: pause / resume
  // ============================================================

  describe('pause and resume', () => {
    it('pauses deposits', async () => {
      await ctx.program.methods
        .pause({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(1);
      expect(vault.redemptionsPaused).toBe(0);
    });

    it('pauses redemptions', async () => {
      await ctx.program.methods
        .pause({ deposits: false, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(1);
      expect(vault.redemptionsPaused).toBe(1);
    });

    it('rejects double-pausing deposits', async () => {
      await assertError(
        ctx.program.methods
          .pause({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'DepositsPaused'
      );
    });

    it('resumes deposits', async () => {
      await ctx.program.methods
        .resume({ deposits: true, redemptions: false })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(0);
      expect(vault.redemptionsPaused).toBe(1);
    });

    it('resumes redemptions', async () => {
      await ctx.program.methods
        .resume({ deposits: false, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(0);
      expect(vault.redemptionsPaused).toBe(0);
    });

    it('rejects resuming non-paused deposits', async () => {
      await assertError(
        ctx.program.methods
          .resume({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'DepositsNotPaused'
      );
    });

    it('rejects resuming non-paused redemptions', async () => {
      await assertError(
        ctx.program.methods
          .resume({ deposits: false, redemptions: true })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'RedemptionsNotPaused'
      );
    });

    it('rejects pause from non-authority', async () => {
      await assertError(
        ctx.program.methods
          .pause({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.unauthorizedKeypair.publicKey })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('rejects resume from non-authority', async () => {
      await assertError(
        ctx.program.methods
          .resume({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.unauthorizedKeypair.publicKey })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('can pause both at once', async () => {
      await ctx.program.methods
        .pause({ deposits: true, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      let vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(1);
      expect(vault.redemptionsPaused).toBe(1);

      await ctx.program.methods
        .resume({ deposits: true, redemptions: true })
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.depositsPaused).toBe(0);
      expect(vault.redemptionsPaused).toBe(0);
    });
  });

  // ============================================================
  // Authority: emergency stop
  // ============================================================

  describe('emergency stop', () => {
    // Proposals created up-front (while vault is still active) so the
    // VaultFrozen tests below can target existing PDAs. Anchor deserializes
    // every account in the struct before evaluating any constraint, so a
    // missing proposal account would surface `AccountNotInitialized` long
    // before vault's `vault_active()` check ever fires.
    let frozenInvestmentProposal: PublicKey;
    let frozenRedemptionProposal: PublicKey;

    beforeAll(async () => {
      const investmentProposalId = nextProposalId(ctx);
      ({ proposalPda: frozenInvestmentProposal } = await createProposal(ctx, investmentProposalId));

      const redemptionProposalId = nextRedemptionId(ctx);
      ({ redemptionPda: frozenRedemptionProposal } = await createRedemptionProposal(ctx, redemptionProposalId));
    });

    it('rejects engage from arbitrary signer', async () => {
      await assertError(
        ctx.program.methods
          .engageEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.unauthorizedKeypair.publicKey })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('rejects lift when not engaged', async () => {
      await assertError(
        ctx.program.methods
          .liftEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'EmergencyStopNotEngaged'
      );
    });

    it('authority engages emergency stop', async () => {
      await ctx.program.methods
        .engageEmergencyStop()
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.emergencyStop).toBe(1);
    });

    it('rejects double-engage', async () => {
      await assertError(
        ctx.program.methods
          .engageEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'EmergencyStopEngaged'
      );
    });

    // Every state-mutating instruction except `lift_emergency_stop` and
    // `update_vault_config` must be gated while the kill switch is engaged.
    // These cases pin that contract so a future instruction that forgets the
    // `vault_active()` constraint trips a test rather than silently keeping a
    // mutation path open. `update_vault_config` is intentionally exempt so
    // the authority can rotate compromised keys during an incident without first
    // lifting the freeze. The matching classification (GATED vs. EXEMPT) is
    // enforced in vault_active_contract.rs.
    it('permits update_vault_config while engaged', async () => {
      const newMinInvestment = new BN(2_000_000);
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: newMinInvestment,
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: null,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: null,
        })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.minInvestment.toString()).toBe(newMinInvestment.toString());
      expect(vault.emergencyStop).toBe(1);

      // Restore so subsequent tests keep the original min_investment.
      await ctx.program.methods
        .updateVaultConfig({
          complianceAuthority: null,
          minInvestment: ctx.MIN_INVESTMENT,
          entryFeeBps: null,
          exitFeeBps: null,
          priceToleranceBps: null,
          oracleWrapper: null,
        })
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          feeRecipient: null,
          offrampDestination: null,
          oracleWrapperConfig: null,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('blocks pause while engaged', async () => {
      await assertError(
        ctx.program.methods
          .pause({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks resume while engaged', async () => {
      await assertError(
        ctx.program.methods
          .resume({ deposits: true, redemptions: false })
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks add_to_vtoken_whitelist while engaged', async () => {
      const newOwner = Keypair.generate();
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, newOwner.publicKey);
      await assertError(
        ctx.program.methods
          .addToVtokenWhitelist(newOwner.publicKey)
          .accountsPartial({
            vault: ctx.vaultPda,
            authority: ctx.authorityKeypair.publicKey,
            vtokenMint: ctx.vtokenMint,
            whitelistEntry,
            systemProgram: SystemProgram.programId,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    // The remaining instructions are gated by `deposits_open` /
    // `redemptions_open` in addition to `vault_active`. The pause-flag check
    // alone would surface `DepositsPaused` / `RedemptionsPaused`; the dedicated
    // `vault_active` constraint must fire first so a frozen vault produces
    // `VaultFrozen` (so the user learns the actual cause, not a downstream
    // gate). For instructions that take an existing proposal account, the
    // PDAs created in `beforeAll` are reused — Anchor deserializes every
    // account in the struct before evaluating constraints, so a missing
    // proposal would short-circuit with `AccountNotInitialized` and mask the
    // `VaultFrozen` we want to assert.
    it('blocks create_investment_proposal while engaged', async () => {
      const proposalId = nextProposalId(ctx);
      const [proposalPda] = getProposalPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const stablecoinAmount = new BN(200_000_000);
      const { attestationWitness, preInstruction } = buildInvestmentAttestation({
        ctx,
        investor: ctx.investorKeypair.publicKey,
        amount: stablecoinAmount,
        requestId: proposalId,
      });
      await assertError(
        ctx.program.methods
          .createInvestmentProposal({
            stablecoinAmount,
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
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks settle_investment while engaged', async () => {
      await assertError(
        ctx.program.methods
          .settleInvestment(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: frozenInvestmentProposal,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorVtoken: ctx.investorVtoken,
            stablecoinVault: ctx.stablecoinVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            feeRecipient: ctx.feeRecipient,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks transfer_to_tokenizer while engaged', async () => {
      await assertError(
        ctx.program.methods
          .transferToTokenizer()
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: frozenInvestmentProposal,
            authority: ctx.authorityKeypair.publicKey,
            stablecoinVault: ctx.stablecoinVault,
            destination: ctx.tokenizerStablecoin,
            stablecoinMint: ctx.stablecoinMint,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks offset_deposit_redemption while engaged', async () => {
      await assertError(
        ctx.program.methods
          .offsetDepositRedemption(new BN(1_000_000))
          .accountsPartial({
            vault: ctx.vaultPda,
            depositProposal: frozenInvestmentProposal,
            redemptionProposal: frozenRedemptionProposal,
            authority: ctx.authorityKeypair.publicKey,
            depositor: ctx.investorKeypair.publicKey,
            redeemer: ctx.investorKeypair.publicKey,
            depositorVtoken: ctx.investorVtoken,
            redeemerStablecoin: ctx.investorStablecoin,
            feeRecipient: ctx.feeRecipient,
            stablecoinVault: ctx.stablecoinVault,
            vtokenVault: ctx.vtokenVault,
            stablecoinMint: ctx.stablecoinMint,
            vtokenMint: ctx.vtokenMint,
            tokenProgram: TOKEN_PROGRAM_ID,
            depositSnapshot: null,
            redemptionSnapshot: null,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks create_deposit_snapshot while engaged', async () => {
      const snapshotId = new BN(Date.now());
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('deposit_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );
      await assertError(
        ctx.program.methods
          .createDepositSnapshot(snapshotId)
          .accountsPartial({
            vault: ctx.vaultPda,
            snapshot: snapshotPda,
            authority: ctx.authorityKeypair.publicKey,
            systemProgram: SystemProgram.programId,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks create_redemption_proposal while engaged', async () => {
      const proposalId = nextRedemptionId(ctx);
      const [redemptionPda] = getRedemptionPda(ctx, ctx.investorKeypair.publicKey, proposalId);
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, ctx.investorKeypair.publicKey);
      const vtokenAmount = new BN(100_000_000);
      const { attestationWitness, preInstruction } = buildRedemptionAttestation({
        ctx,
        investor: ctx.investorKeypair.publicKey,
        amount: vtokenAmount,
        requestId: proposalId,
      });
      await assertError(
        ctx.program.methods
          .createRedemptionProposal({
            vtokenAmount,
            proposalId,
            attestationWitness,
          })
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: redemptionPda,
            payer: ctx.investorKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            vtokenMint: ctx.vtokenMint,
            investorVtoken: ctx.investorVtoken,
            vtokenVault: ctx.vtokenVault,
            stablecoinVault: ctx.stablecoinVault,
            whitelistEntry,
            instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .preInstructions([preInstruction])
          .signers([ctx.investorKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('blocks settle_redemption while engaged', async () => {
      await assertError(
        ctx.program.methods
          .settleRedemption(new BN(1))
          .accountsPartial({
            vault: ctx.vaultPda,
            proposal: frozenRedemptionProposal,
            authority: ctx.authorityKeypair.publicKey,
            investor: ctx.investorKeypair.publicKey,
            investorStablecoin: ctx.investorStablecoin,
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
        'VaultFrozen'
      );
    });

    it('blocks create_redemption_snapshot while engaged', async () => {
      const snapshotId = new BN(Date.now() + 1);
      const [snapshotPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('redemption_snapshot'), ctx.vaultPda.toBuffer(), snapshotId.toArrayLike(Buffer, 'le', 8)],
        ctx.program.programId
      );
      await assertError(
        ctx.program.methods
          .createRedemptionSnapshot(snapshotId)
          .accountsPartial({
            vault: ctx.vaultPda,
            snapshot: snapshotPda,
            authority: ctx.authorityKeypair.publicKey,
            systemProgram: SystemProgram.programId,
          })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'VaultFrozen'
      );
    });

    it('rejects lift from compliance authority', async () => {
      await assertError(
        ctx.program.methods
          .liftEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.complianceKeypair.publicKey })
          .signers([ctx.complianceKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('rejects lift from arbitrary signer', async () => {
      await assertError(
        ctx.program.methods
          .liftEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.unauthorizedKeypair.publicKey })
          .signers([ctx.unauthorizedKeypair])
          .rpc(),
        'Unauthorized'
      );
    });

    it('authority lifts emergency stop', async () => {
      await ctx.program.methods
        .liftEmergencyStop()
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.emergencyStop).toBe(0);
    });

    it('rejects double-lift', async () => {
      await assertError(
        ctx.program.methods
          .liftEmergencyStop()
          .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
          .signers([ctx.authorityKeypair])
          .rpc(),
        'EmergencyStopNotEngaged'
      );
    });

    it('authority can also engage emergency stop', async () => {
      await ctx.program.methods
        .engageEmergencyStop()
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();

      const vault = await ctx.program.account.vault.fetch(ctx.vaultPda);
      expect(vault.emergencyStop).toBe(1);

      // Restore unfrozen state for the final assertion.
      await ctx.program.methods
        .liftEmergencyStop()
        .accountsPartial({ vault: ctx.vaultPda, authority: ctx.authorityKeypair.publicKey })
        .signers([ctx.authorityKeypair])
        .rpc();
    });

    it('add_to_vtoken_whitelist works again after lift', async () => {
      const newOwner = Keypair.generate();
      const [whitelistEntry] = getVaultWhitelistEntryPda(ctx.vtokenMint, newOwner.publicKey);
      await ctx.program.methods
        .addToVtokenWhitelist(newOwner.publicKey)
        .accountsPartial({
          vault: ctx.vaultPda,
          authority: ctx.authorityKeypair.publicKey,
          vtokenMint: ctx.vtokenMint,
          whitelistEntry,
          systemProgram: SystemProgram.programId,
        })
        .signers([ctx.authorityKeypair])
        .rpc();
    });
  });
});
