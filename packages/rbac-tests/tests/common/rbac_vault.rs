use super::*;
use crate::common::rbac::accounts::VaultAuthority;
use anchor_lang::solana_program::system_program;
use anchor_lang::{AnchorSerialize, Discriminator};
use litesvm_token::{
    spl_token::{
        self,
        instruction::{set_authority, AuthorityType},
    },
    CreateMint,
};
use rstest::fixture;
use test_support::svm::Account;

/// A vault built via the real `vault::initialize_vault` (full mints + ATAs)
/// and then bound to rbac.
pub struct RbacBackedVault {
    pub ctx: RbacTestContext,
    pub vault_pubkey: Pubkey,
    pub vault_authority_pubkey: Pubkey,
}

/// What the [`rbac_fixture`] fixture hands to a test: the bound vault and the
/// keypair the fixture used as rbac admin during setup.
pub struct RbacFixture {
    pub rbac_backed_vault: RbacBackedVault,
    pub original_admin: Keypair,
}

impl RbacBackedVault {
    pub fn vault(&self) -> Vault {
        self.ctx.read_vault(self.vault_pubkey)
    }

    pub fn vault_authority(&self) -> VaultAuthority {
        self.ctx
            .get_account::<VaultAuthority>(&self.vault_authority_pubkey)
    }

    /// Authority granted permission to invoke the given vault ix, or
    /// `Pubkey::default()` if the slot is fail-closed.
    pub fn ix_authority_for<Ix: Discriminator>(&self) -> Pubkey {
        self.vault_authority()
            .granted_authority(Ix::DISCRIMINATOR[0])
    }

    /// Rotate the rbac admin from `current` to a freshly generated, funded keypair.
    pub fn rotate_vault_authority_admin(&mut self, current: &Keypair) -> Keypair {
        let next = self.ctx.new_funded_keypair();
        self.try_rotate_vault_authority_admin(current, &next)
            .assert_success();
        next
    }

    /// Variant of [`Self::rotate_vault_authority_admin`] that returns the raw
    /// `TransactionResult` and takes the next admin keypair explicitly, for
    /// negative tests that probe failure paths.
    #[must_use]
    pub fn try_rotate_vault_authority_admin(
        &mut self,
        current: &Keypair,
        next: &Keypair,
    ) -> TransactionResult {
        self.ctx.execute_rbac_ix(
            rbac::client::accounts::SetVaultAuthorityAdmin {
                vault_authority: self.vault_authority_pubkey,
                admin: current.pubkey(),
                new_admin: next.pubkey(),
            },
            rbac::client::args::SetVaultAuthorityAdmin {},
            &[current, next],
        )
    }

    /// Send `set_vault_ix_permission` signed by `signer`, granting `authority`
    /// permission to invoke the vault ix identified by `Ix`. Caller asserts the
    /// outcome (`.assert_success()` / `.assert_anchor_error(..)`).
    #[must_use]
    pub fn grant_as<Ix: Discriminator>(
        &mut self,
        signer: &Keypair,
        authority: Pubkey,
    ) -> TransactionResult {
        self.grant_raw(signer, Ix::DISCRIMINATOR[0], authority)
    }

    /// Variant of [`Self::grant_as`] that takes a raw discriminator byte,
    /// for negative tests that probe invalid/out-of-range discriminators.
    #[must_use]
    pub fn grant_raw(
        &mut self,
        signer: &Keypair,
        discriminator: u8,
        authority: Pubkey,
    ) -> TransactionResult {
        let ix = set_vault_ix_permission_ix(
            self.vault_authority_pubkey,
            signer.pubkey(),
            discriminator,
            authority,
        );
        self.ctx.execute_instruction(ix, &[signer])
    }

    /// Drive `rbac::pause` as `signer`. Pause has no special status in rbac;
    /// it's just one gated ix that tests use to exercise the generic gated path.
    /// Caller asserts the outcome.
    #[must_use]
    pub fn pause_vault(
        &mut self,
        signer: &Keypair,
        deposits: bool,
        redemptions: bool,
    ) -> TransactionResult {
        self.ctx.execute_rbac_ix(
            rbac::client::accounts::Pause {
                vault_authority: self.vault_authority_pubkey,
                vault: self.vault_pubkey,
                signer: signer.pubkey(),
                vault_program: vault::ID,
            },
            rbac::client::args::Pause {
                params: rbac::types::PauseParams {
                    deposits,
                    redemptions,
                },
                expires_at: NEVER_EXPIRES,
            },
            &[signer],
        )
    }

    /// Counterpart to [`Self::pause_vault`] for `rbac::resume`.
    #[must_use]
    pub fn resume_vault(
        &mut self,
        signer: &Keypair,
        deposits: bool,
        redemptions: bool,
    ) -> TransactionResult {
        self.ctx.execute_rbac_ix(
            rbac::client::accounts::Resume {
                vault_authority: self.vault_authority_pubkey,
                vault: self.vault_pubkey,
                signer: signer.pubkey(),
                vault_program: vault::ID,
            },
            rbac::client::args::Resume {
                params: rbac::types::ResumeParams {
                    deposits,
                    redemptions,
                },
                expires_at: NEVER_EXPIRES,
            },
            &[signer],
        )
    }
}

#[fixture]
pub fn rbac_fixture(mut ctx: RbacTestContext) -> RbacFixture {
    let bootstrap = ctx.new_funded_keypair();
    let rbac_admin = ctx.new_funded_keypair();
    let oracle_wrapper_admin = ctx.new_funded_keypair();
    let stablecoin_mint_authority = Keypair::new();
    let vtoken_deployer = ctx.new_funded_keypair();
    let vault_id: u64 = 1;
    let (vault, _) = vault_pda(vault_id);

    let stablecoin_mint = CreateMint::new(&mut ctx.svm, &bootstrap)
        .authority(&stablecoin_mint_authority.pubkey())
        .decimals(6)
        .send()
        .unwrap();

    // vToken mint — created under a transient deployer key, then the mint +
    // freeze authority are handed to the vault PDA. `initialize_vault` below
    // validates that handoff. After this, `vtoken_deployer` has no powers.
    let vtoken_mint = CreateMint::new(&mut ctx.svm, &vtoken_deployer)
        .authority(&vtoken_deployer.pubkey())
        .freeze_authority(&vtoken_deployer.pubkey())
        .decimals(6)
        .send()
        .unwrap();
    let hand_off_mint = set_authority(
        &spl_token::ID,
        &vtoken_mint,
        Some(&vault),
        AuthorityType::MintTokens,
        &vtoken_deployer.pubkey(),
        &[],
    )
    .unwrap();
    let hand_off_freeze = set_authority(
        &spl_token::ID,
        &vtoken_mint,
        Some(&vault),
        AuthorityType::FreezeAccount,
        &vtoken_deployer.pubkey(),
        &[],
    )
    .unwrap();
    ctx.execute_instructions(vec![hand_off_mint, hand_off_freeze], &[&vtoken_deployer])
        .assert_success();

    // Vault token accounts (authority = vault PDA).
    let stablecoin_vault = ctx.new_token_account_for(&bootstrap, &stablecoin_mint, &vault);
    let vtoken_vault = ctx.new_token_account_for(&bootstrap, &vtoken_mint, &vault);

    // Fee recipient + offramp destination — owned by bootstrap (representative
    // of an off-vault wallet; identity isn't material for these tests).
    let fee_recipient = ctx.new_token_account(&bootstrap, &stablecoin_mint);
    let offramp_destination = ctx.new_token_account(&bootstrap, &stablecoin_mint);

    // Seed the singleton protocol config so `initialize_vault` accepts
    // `bootstrap` as the init authority. Each LiteSVM instance is isolated, so
    // inject it directly rather than routing through the upgrade-authority-
    // gated `initialize_protocol_config`.
    let (config_pda, config_bump) = protocol_config_pda();
    {
        let cfg = ProtocolConfig {
            init_authority: bootstrap.pubkey(),
            bump: config_bump,
        };
        let mut data = ProtocolConfig::DISCRIMINATOR.to_vec();
        cfg.serialize(&mut data).unwrap();
        let lamports = ctx.svm.minimum_balance_for_rent_exemption(data.len());
        ctx.svm
            .set_account(
                config_pda,
                Account {
                    lamports,
                    data,
                    owner: vault::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
    }

    // Create OracleWrapper config account addresses
    let (v_token_wrapper, v_token_price_feed) =
        setup_oracle_wrapper(&mut ctx, 27, &oracle_wrapper_admin);
    let (stablecoin_wrapper, stablecoin_feed) =
        setup_oracle_wrapper(&mut ctx, 42, &oracle_wrapper_admin);

    // Real initialize_vault — bootstrap signs and pays. After this, vault
    // authority is `bootstrap.pubkey()`.
    ctx.execute_instruction(
        Program::new(vault::ID)
            .accounts(vault::client::accounts::InitializeVault {
                vault,
                payer: bootstrap.pubkey(),
                authority: bootstrap.pubkey(),
                config: config_pda,
                stablecoin_mint,
                vtoken_mint,
                stablecoin_vault,
                vtoken_vault,
                fee_recipient,
                offramp_destination,
                vtoken_oracle_config: v_token_wrapper,
                stablecoin_oracle_config: stablecoin_wrapper,
                token_program: spl_token::ID,
                system_program: system_program::ID,
            })
            .args(vault::client::args::InitializeVault {
                params: vault::types::InitializeVaultParams {
                    vault_id,
                    compliance_authority: bootstrap.pubkey(),
                    min_investment: 1_000_000, // 1 stablecoin
                    entry_fee_bps: 0,
                    exit_fee_bps: 0,
                    price_tolerance_bps: 1_000, // 10% (protocol max) — wide enough for tests
                    vtoken_oracle_wrapper_config: v_token_wrapper,
                    vtoken_feed: v_token_price_feed,
                    stablecoin_oracle_wrapper_config: stablecoin_wrapper,
                    stablecoin_feed: stablecoin_feed,
                },
            })
            .instruction(),
        &[&bootstrap],
    )
    .assert_success();

    // Create the vault's fee-escrow PDA (separate instruction; required before
    // any deposit).
    ctx.execute_instruction(
        Program::new(vault::ID)
            .accounts(vault::client::accounts::InitializeFeeEscrow {
                vault,
                payer: bootstrap.pubkey(),
                stablecoin_mint,
                fee_escrow: fee_escrow_pda(vault).0,
                token_program: spl_token::ID,
                system_program: system_program::ID,
            })
            .args(vault::client::args::InitializeFeeEscrow {})
            .instruction(),
        &[&bootstrap],
    )
    .assert_success();

    // bind_vault: rotates vault.authority to the rbac PDA.
    let vault_authority = ctx.bind_vault(vault, &bootstrap, &rbac_admin);

    let mut rbac_backed_vault = RbacBackedVault {
        ctx,
        vault_pubkey: vault,
        vault_authority_pubkey: vault_authority,
    };

    // Open the vault, which `initialize_vault` created paused. Through the proxy
    // under a granted permission, because that is the only route a bound vault
    // has, then revoked again so tests still see the empty permission table they
    // assert against. Tests get an open vault because most of them start by
    // pausing it, and a rejected pause is only observable on one that is open.
    rbac_backed_vault
        .grant_as::<vault::client::args::Resume>(&rbac_admin, rbac_admin.pubkey())
        .assert_success();
    rbac_backed_vault
        .resume_vault(&rbac_admin, true, true)
        .assert_success();
    rbac_backed_vault
        .grant_as::<vault::client::args::Resume>(&rbac_admin, Pubkey::default())
        .assert_success();

    RbacFixture {
        rbac_backed_vault,
        original_admin: rbac_admin,
    }
}

fn setup_oracle_wrapper(
    ctx: &mut RbacTestContext,
    oracle_id: u64,
    oracle_wrapper_admin: &Keypair,
) -> (Pubkey, Pubkey) {
    let oracle_wrapper_pda = oracle_wrapper_pda(oracle_id);
    let price_feed_pda = price_feed_pda(oracle_id);

    ctx.execute_instruction(
        Program::new(oracle_wrapper::ID)
            .accounts(oracle_local::client::accounts::InitializeLocalMode {
                oracle_wrapper: oracle_wrapper_pda,
                payer: oracle_wrapper_admin.pubkey(),
                admin: oracle_wrapper_admin.pubkey(),
                price_feed: price_feed_pda,
                system_program: system_program::ID,
            })
            .args(oracle_local::client::args::InitializeLocalMode {
                params: oracle_local::types::OracleWrapperLocalParams {
                    oracle_wrapper_id: oracle_id,
                    staleness_threshold_seconds: 3600,
                },
            })
            .instruction(),
        &[&oracle_wrapper_admin],
    )
    .assert_success();

    return (oracle_wrapper_pda, price_feed_pda);
}
