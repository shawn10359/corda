//! End-to-end emergency-stop scenario against `solana-test-validator`, with
//! three rbac roles (Compliance / Operator / Risk) and the close+reclaim_rent
//! pattern exercised on the post-lift settle.

#![allow(dead_code)]

mod common;

use anchor_lang::error::ErrorCode;
use anchor_lang::Discriminator;
use common::*;
use rstest::{fixture, rstest};
use std::time;
use vault_core::errors::VaultError;

#[fixture]
fn validator_session() -> Option<ValidatorSession> {
    ValidatorSession::try_new()
}

#[rstest]
fn emergency_stop_blocks_then_lifts_to_completion(validator_session: Option<ValidatorSession>) {
    let Some(validator_session) = validator_session else {
        return;
    };
    // 5-minute attestation validity; comfortably covers the test's runtime.
    let attestation_expires_at = time::SystemTime::now()
        .duration_since(time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
        + 300;

    let vault_operator = validator_session.fund_new_keypair(100_000_000);
    let risk_officer = validator_session.fund_new_keypair(100_000_000);
    let investor = validator_session.fund_new_keypair(100_000_000);
    let stranger = validator_session.fund_new_keypair(100_000_000);

    let investor_deposit: u64 = 10_000_000;
    validator_session.mint_stablecoin(investor.pubkey(), investor_deposit);

    // Bind, then layer on the role permissions one authority at a time.
    let rbac_admin = validator_session.bind_vault().unwrap();
    // Make the vault compliance_authority control the vtoken whitelist. In production this would
    // probably be a second key held by the same compliance org.
    validator_session
        .grant(
            &rbac_admin,
            &[vault::client::args::AddToVtokenWhitelist::DISCRIMINATOR],
            validator_session.compliance_authority.pubkey(),
        )
        .unwrap();
    validator_session
        .grant(
            &rbac_admin,
            &[
                vault::client::args::SettleInvestment::DISCRIMINATOR,
                vault::client::args::SettleRedemption::DISCRIMINATOR,
            ],
            vault_operator.pubkey(),
        )
        .unwrap();
    validator_session
        .grant(
            &rbac_admin,
            &[
                vault::client::args::EngageEmergencyStop::DISCRIMINATOR,
                vault::client::args::LiftEmergencyStop::DISCRIMINATOR,
                vault::client::args::UpdateVaultConfig::DISCRIMINATOR,
            ],
            risk_officer.pubkey(),
        )
        .unwrap();

    // The vault is still closed — `initialize_vault` created it paused — so take
    // it live the way a deployment does: an operator holding the granted `resume`
    // permission calls the proxy.
    validator_session
        .grant(
            &rbac_admin,
            &[vault::client::args::Resume::DISCRIMINATOR],
            vault_operator.pubkey(),
        )
        .unwrap();
    validator_session.resume_vault(&vault_operator).unwrap();
    let vault = validator_session.read_vault();
    assert_eq!(vault.deposits_paused, 0);
    assert_eq!(vault.redemptions_paused, 0);

    // Whitelist + subscribe + settle so the investor holds vTokens.
    validator_session
        .whitelist_investor(&validator_session.compliance_authority, investor.pubkey())
        .unwrap();

    let (investment_proposal, _) = validator_session
        .create_investment_proposal(&investor, investor_deposit, attestation_expires_at)
        .unwrap();
    validator_session
        .settle_investment(
            &vault_operator,
            investment_proposal,
            investor.pubkey(),
            investor_deposit,
        )
        .unwrap();
    let vtoken_balance = validator_session.vtoken_balance(investor.pubkey());
    assert!(vtoken_balance > 0);

    // In-flight redemption that emergency stop will interrupt.
    let (redemption_proposal, _) = validator_session
        .create_redemption_proposal(&investor, vtoken_balance, attestation_expires_at)
        .unwrap();

    // Whitelist stranger pre-stop so the post-stop negative reaches the
    // `vault_active()` check (not the missing-whitelist short-circuit).
    let stranger_attempted_deposit: u64 = 5_000_000;
    validator_session.mint_stablecoin(stranger.pubkey(), stranger_attempted_deposit);
    validator_session
        .whitelist_investor(&validator_session.compliance_authority, stranger.pubkey())
        .unwrap();

    // Risk engages the emergency stop.
    validator_session
        .engage_emergency_stop(&risk_officer)
        .unwrap();
    assert!(
        validator_session.read_vault().is_emergency_stopped(),
        "emergency stop engaged"
    );

    // Operator can't settle the open redemption.
    validator_session
        .settle_redemption(
            &vault_operator,
            redemption_proposal,
            investor.pubkey(),
            vtoken_balance,
        )
        .expect_error(VaultError::VaultFrozen);

    // New investor flow is blocked.
    validator_session
        .create_investment_proposal(
            &stranger,
            stranger_attempted_deposit,
            attestation_expires_at,
        )
        .expect_error(VaultError::VaultFrozen);

    // Compliance can't whitelist new investors. Fresh pubkey here so
    // `init`'s already-allocated PDA short-circuit doesn't mask the freeze.
    let newcomer = Keypair::new();
    validator_session
        .whitelist_investor(&validator_session.compliance_authority, newcomer.pubkey())
        .expect_error(VaultError::VaultFrozen);

    // Carve-out: update_vault_config is intentionally allowed under emergency.
    validator_session
        .update_vault_config(
            &risk_officer,
            rbac::types::UpdateVaultConfigParams {
                compliance_authority: None,
                min_investment: Some(2_000_000),
                entry_fee_bps: None,
                exit_fee_bps: None,
                price_tolerance_bps: None,
                oracle_wrapper: None,
            },
            None,
            None,
            None,
        )
        .unwrap();
    assert_eq!(validator_session.read_vault().min_investment, 2_000_000);

    // Operator wasn't granted `lift_emergency_stop`.
    validator_session
        .lift_emergency_stop(&vault_operator)
        .expect_error(VaultError::Unauthorized);

    validator_session
        .lift_emergency_stop(&risk_officer)
        .unwrap();
    assert!(
        validator_session.read_vault().vault_active(),
        "vault active again"
    );

    // Settle the in-flight redemption and reclaim the proposal account's rent in one tx.
    //
    // `bind_vault` writes the admin as the destination, so reading the bound value back is
    // what proves `ensure_bound`'s paired `set_rent_destination` landed.
    let rent_destination = validator_session.read_vault_authority().rent_destination;
    assert_eq!(
        rent_destination,
        validator_session.payer.pubkey(),
        "the bind's paired set_rent_destination must have taken effect"
    );
    assert_ne!(rent_destination, rbac_admin.pubkey());
    validator_session
        .settle_redemption(
            &vault_operator,
            redemption_proposal,
            investor.pubkey(),
            vtoken_balance,
        )
        .unwrap();
    assert!(!validator_session.account_exists(redemption_proposal));
    // Zero fees + $1 oracle price: investor's full deposit comes back.
    assert_eq!(
        validator_session.stablecoin_balance(investor.pubkey()),
        investor_deposit
    );
    // Checked on the vault authority, since other tests spend from the rent destination.
    let vault_authority = validator_session
        .client
        .get_account(&validator_session.vault_authority())
        .unwrap();
    assert_eq!(
        vault_authority.lamports,
        validator_session
            .client
            .get_minimum_balance_for_rent_exemption(vault_authority.data.len())
            .unwrap()
    );
}

/// `update_vault_config` must reject a fee_recipient / offramp_destination
/// that is not a stablecoin token account, and persist the value only when it is.
#[rstest]
fn update_vault_config_validates_token_accounts(validator_session: Option<ValidatorSession>) {
    let Some(validator_session) = validator_session else {
        return;
    };

    let risk_officer = validator_session.fund_new_keypair(100_000_000);
    let rbac_admin = validator_session.bind_vault().unwrap();
    validator_session
        .grant(
            &rbac_admin,
            &[vault::client::args::UpdateVaultConfig::DISCRIMINATOR],
            risk_officer.pubkey(),
        )
        .unwrap();

    let stablecoin_mint = validator_session.read_vault().stablecoin_mint;

    let no_scalar_params = || rbac::types::UpdateVaultConfigParams {
        compliance_authority: None,
        min_investment: None,
        entry_fee_bps: None,
        exit_fee_bps: None,
        price_tolerance_bps: None,
        oracle_wrapper: None,
    };

    // Happy path: genuine stablecoin token accounts are accepted and persisted.
    let new_fee_recipient =
        validator_session.create_token_account(stablecoin_mint, risk_officer.pubkey());
    let new_offramp =
        validator_session.create_token_account(stablecoin_mint, risk_officer.pubkey());
    validator_session
        .update_vault_config(
            &risk_officer,
            no_scalar_params(),
            Some(new_fee_recipient),
            Some(new_offramp),
            None,
        )
        .unwrap();
    let vault = validator_session.read_vault();
    assert_eq!(vault.fee_recipient, new_fee_recipient);
    assert_eq!(vault.offramp_destination, new_offramp);

    // A token account for a different mint is rejected by the `token::mint`
    // constraint.
    let other_mint = validator_session.create_mint(&risk_officer.pubkey(), None, 6);
    let wrong_mint_account =
        validator_session.create_token_account(other_mint, risk_officer.pubkey());
    validator_session
        .update_vault_config(
            &risk_officer,
            no_scalar_params(),
            Some(wrong_mint_account),
            None,
            None,
        )
        .expect_error(ErrorCode::ConstraintTokenMint);

    // A key that is not a token account at all fails to deserialize as one.
    validator_session
        .update_vault_config(
            &risk_officer,
            no_scalar_params(),
            Some(risk_officer.pubkey()),
            None,
            None,
        )
        .expect_error(ErrorCode::AccountOwnedByWrongProgram);

    // The rejected updates left the persisted values untouched.
    let vault = validator_session.read_vault();
    assert_eq!(vault.fee_recipient, new_fee_recipient);
    assert_eq!(vault.offramp_destination, new_offramp);
}
