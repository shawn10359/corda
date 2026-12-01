//! Vault-level tests for the protocol-config lifecycle — bootstrapping the
//! singleton `ProtocolConfig` (`initialize_protocol_config`), pinning who may
//! create vaults (`initialize_vault`), and rotating the pinned authority
//! (`set_init_authority`, `reset_init_authority`). None of this involves the
//! rbac program.

mod common;

use anchor_lang::solana_program::system_program;
use common::*;
use litesvm_token::{spl_token, CreateAccount, CreateMint};
use rstest::rstest;
use vault_core::state::Vault;

// --- initialize_protocol_config -------------------------------------------

#[rstest]
fn initialize_protocol_config_pins_the_init_authority(mut ctx: VaultTestContext) {
    let upgrade_authority = Keypair::new();
    ctx.set_upgrade_authority(upgrade_authority.pubkey());
    let init_authority = Keypair::new();
    let payer = ctx.new_funded_keypair();

    initialize_protocol_config(
        &mut ctx,
        init_authority.pubkey(),
        upgrade_authority.pubkey(),
        payer.pubkey(),
        &[&payer, &upgrade_authority],
    )
    .assert_success();

    let cfg: ProtocolConfig = ctx.get_account(&protocol_config_pda().0);
    assert_eq!(cfg.init_authority, init_authority.pubkey());
}

#[rstest]
fn initialize_protocol_config_errors_when_signer_is_not_the_upgrade_authority(
    mut ctx: VaultTestContext,
) {
    let upgrade_authority = ctx.new_funded_keypair();
    ctx.set_upgrade_authority(upgrade_authority.pubkey());
    let impostor = ctx.new_funded_keypair();
    let init_authority = Keypair::new();

    // `impostor` signs in the upgrade authority's place, so the `program_data`
    // `upgrade_authority_address == Some(upgrade_authority)` constraint rejects it.
    initialize_protocol_config(
        &mut ctx,
        init_authority.pubkey(),
        impostor.pubkey(),
        impostor.pubkey(),
        &[&impostor],
    )
    .assert_anchor_error("Unauthorized");
}

// --- initialize_vault ------------------------------------------------------

#[rstest]
fn initialize_vault_errors_when_authority_is_not_the_pinned_init_authority(
    mut ctx: VaultTestContext,
) {
    let init_authority = Keypair::new(); // pinned in the config; only its pubkey matters
    let impostor = ctx.new_funded_keypair();
    ctx.write_protocol_config(init_authority.pubkey());

    // Everything but the authority is valid, so account validation gets past the
    // mints and token accounts and reaches the `config.init_authority == authority`
    // constraint — which rejects `impostor` signing in the pinned authority's place.
    let vault_id = 1;
    let (vault, _) = vault_pda(vault_id);
    let accounts = create_vault_accounts(&mut ctx, &impostor, vault);
    // Oracle wiring is arbitrary — the `config.init_authority == authority` check
    // rejects the impostor before oracle validation runs — but keep the accounts
    // and params pinned to the same addresses.
    let (vtoken_oracle_config, vtoken_feed) = setup_oracle_wrapper(&mut ctx, 27, &impostor);
    let (stablecoin_oracle_config, stablecoin_feed) = setup_oracle_wrapper(&mut ctx, 42, &impostor);
    let ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::InitializeVault {
            vault,
            payer: impostor.pubkey(),
            authority: impostor.pubkey(),
            config: protocol_config_pda().0,
            stablecoin_mint: accounts.stablecoin_mint,
            vtoken_mint: accounts.vtoken_mint,
            stablecoin_vault: accounts.stablecoin_vault,
            vtoken_vault: accounts.vtoken_vault,
            fee_recipient: accounts.fee_recipient,
            offramp_destination: accounts.offramp_destination,
            vtoken_oracle_config,
            stablecoin_oracle_config,
            token_program: spl_token::ID,
            system_program: system_program::ID,
        })
        .args(vault::client::args::InitializeVault {
            params: vault::types::InitializeVaultParams {
                vault_id,
                compliance_authority: Pubkey::new_unique(),
                min_investment: 0,
                entry_fee_bps: 0,
                exit_fee_bps: 0,
                price_tolerance_bps: 0,
                vtoken_oracle_wrapper_config: vtoken_oracle_config,
                vtoken_feed,
                stablecoin_oracle_wrapper_config: stablecoin_oracle_config,
                stablecoin_feed,
            },
        })
        .instruction();

    ctx.execute_instruction(ix, &[&impostor])
        .assert_anchor_error("Unauthorized");
}

#[rstest]
fn initialize_vault_accepts_a_payer_separate_from_authority(mut ctx: VaultTestContext) {
    let authority = Keypair::new();
    let payer = ctx.new_funded_keypair();
    ctx.write_protocol_config(authority.pubkey());

    let vault_id = 2;
    let (vault, _) = vault_pda(vault_id);
    let accounts = create_vault_accounts(&mut ctx, &payer, vault);
    let (vtoken_oracle_config, vtoken_feed) = setup_oracle_wrapper(&mut ctx, 28, &payer);
    let (stablecoin_oracle_config, stablecoin_feed) = setup_oracle_wrapper(&mut ctx, 43, &payer);
    let ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::InitializeVault {
            vault,
            payer: payer.pubkey(),
            authority: authority.pubkey(),
            config: protocol_config_pda().0,
            stablecoin_mint: accounts.stablecoin_mint,
            vtoken_mint: accounts.vtoken_mint,
            stablecoin_vault: accounts.stablecoin_vault,
            vtoken_vault: accounts.vtoken_vault,
            fee_recipient: accounts.fee_recipient,
            offramp_destination: accounts.offramp_destination,
            vtoken_oracle_config,
            stablecoin_oracle_config,
            token_program: spl_token::ID,
            system_program: system_program::ID,
        })
        .args(vault::client::args::InitializeVault {
            params: vault::types::InitializeVaultParams {
                vault_id,
                compliance_authority: Pubkey::new_unique(),
                min_investment: 0,
                entry_fee_bps: 0,
                exit_fee_bps: 0,
                price_tolerance_bps: 0,
                vtoken_oracle_wrapper_config: vtoken_oracle_config,
                vtoken_feed,
                stablecoin_oracle_wrapper_config: stablecoin_oracle_config,
                stablecoin_feed,
            },
        })
        .instruction();

    ctx.execute_instruction(ix, &[&payer, &authority])
        .assert_success();

    let initialized: Vault = ctx.get_account(&vault);
    assert_eq!(initialized.authority, authority.pubkey());
}

// --- set_init_authority ----------------------------------------------------

#[rstest]
fn set_init_authority_rotates_to_a_signing_new_authority(mut ctx: VaultTestContext) {
    let current = ctx.new_funded_keypair();
    let incoming = Keypair::new();
    let config = ctx.write_protocol_config(current.pubkey());

    set_init_authority(
        &mut ctx,
        config,
        current.pubkey(),
        incoming.pubkey(),
        &[&current, &incoming],
    )
    .assert_success();

    let cfg: ProtocolConfig = ctx.get_account(&config);
    assert_eq!(cfg.init_authority, incoming.pubkey());
}

#[rstest]
fn set_init_authority_errors_when_signer_is_not_the_current_authority(mut ctx: VaultTestContext) {
    let current = Keypair::new(); // the real init authority (pubkey only)
    let impostor = ctx.new_funded_keypair();
    let incoming = Keypair::new();
    let config = ctx.write_protocol_config(current.pubkey());

    // `impostor` signs in `current`'s place → `config.init_authority != authority`.
    set_init_authority(
        &mut ctx,
        config,
        impostor.pubkey(),
        incoming.pubkey(),
        &[&impostor, &incoming],
    )
    .assert_anchor_error("Unauthorized");
}

#[rstest]
fn set_init_authority_errors_when_new_authority_does_not_sign(mut ctx: VaultTestContext) {
    let current = ctx.new_funded_keypair();
    let incoming = Keypair::new();
    let config = ctx.write_protocol_config(current.pubkey());

    // Demote `new_authority` to a non-signer: the program's `Signer<'info>`
    // constraint on it must reject the rotation.
    let mut ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::SetInitAuthority {
            config,
            authority: current.pubkey(),
            new_authority: incoming.pubkey(),
        })
        .args(vault::client::args::SetInitAuthority {})
        .instruction();
    for meta in ix.accounts.iter_mut() {
        if meta.pubkey == incoming.pubkey() {
            meta.is_signer = false;
        }
    }

    ctx.execute_instruction(ix, &[&current]).assert_failure();
}

// --- reset_init_authority --------------------------------------------------

#[rstest]
fn reset_init_authority_rotates_without_the_current_or_new_authority_signing(
    mut ctx: VaultTestContext,
) {
    let upgrade_authority = ctx.new_funded_keypair();
    ctx.set_upgrade_authority(upgrade_authority.pubkey());
    let lost = Keypair::new();
    let incoming = Pubkey::new_unique();
    let config = ctx.write_protocol_config(lost.pubkey());

    // Neither `lost` nor `incoming` signs, which is what makes this the recovery
    // path for an `init_authority` whose key is gone.
    reset_init_authority(
        &mut ctx,
        incoming,
        upgrade_authority.pubkey(),
        &[&upgrade_authority],
    )
    .assert_success();

    let cfg: ProtocolConfig = ctx.get_account(&config);
    assert_eq!(cfg.init_authority, incoming);
}

#[rstest]
fn reset_init_authority_errors_when_signer_is_not_the_upgrade_authority(mut ctx: VaultTestContext) {
    let upgrade_authority = ctx.new_funded_keypair();
    ctx.set_upgrade_authority(upgrade_authority.pubkey());
    let current = ctx.new_funded_keypair();
    ctx.write_protocol_config(current.pubkey());

    // The current init authority holds no privilege here, so its signature does
    // not stand in for the upgrade authority's.
    reset_init_authority(
        &mut ctx,
        Pubkey::new_unique(),
        current.pubkey(),
        &[&current],
    )
    .assert_anchor_error("Unauthorized");
}

// --- helpers ---------------------------------------------------------------

/// The mints and token accounts `initialize_vault` validates, all under the
/// legacy SPL Token program. The vToken mint and both vault token accounts are
/// owned by the (not-yet-created) `vault` PDA, satisfying the instruction's
/// `mint::`/`token::` constraints.
struct VaultAccounts {
    stablecoin_mint: Pubkey,
    vtoken_mint: Pubkey,
    stablecoin_vault: Pubkey,
    vtoken_vault: Pubkey,
    fee_recipient: Pubkey,
    offramp_destination: Pubkey,
}

fn create_vault_accounts(
    ctx: &mut VaultTestContext,
    payer: &Keypair,
    vault: Pubkey,
) -> VaultAccounts {
    let stablecoin_mint = CreateMint::new(&mut ctx.svm, payer)
        .decimals(6)
        .send()
        .unwrap();
    let vtoken_mint = CreateMint::new(&mut ctx.svm, payer)
        .decimals(6)
        .authority(&vault)
        .freeze_authority(&vault)
        .send()
        .unwrap();
    let stablecoin_vault = CreateAccount::new(&mut ctx.svm, payer, &stablecoin_mint)
        .owner(&vault)
        .send()
        .unwrap();
    let vtoken_vault = CreateAccount::new(&mut ctx.svm, payer, &vtoken_mint)
        .owner(&vault)
        .send()
        .unwrap();
    let fee_recipient = CreateAccount::new(&mut ctx.svm, payer, &stablecoin_mint)
        .send()
        .unwrap();
    let offramp_destination = CreateAccount::new(&mut ctx.svm, payer, &stablecoin_mint)
        .send()
        .unwrap();
    VaultAccounts {
        stablecoin_mint,
        vtoken_mint,
        stablecoin_vault,
        vtoken_vault,
        fee_recipient,
        offramp_destination,
    }
}

// --- instruction builders --------------------------------------------------

fn program_data_pda() -> Pubkey {
    Pubkey::find_program_address(
        &[vault::ID.as_ref()],
        &anchor_lang::solana_program::bpf_loader_upgradeable::ID,
    )
    .0
}

fn initialize_protocol_config(
    ctx: &mut VaultTestContext,
    init_authority: Pubkey,
    upgrade_authority: Pubkey,
    payer: Pubkey,
    signers: &[&Keypair],
) -> TransactionResult {
    let ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::InitializeProtocolConfig {
            config: protocol_config_pda().0,
            payer,
            upgrade_authority,
            program: vault::ID,
            program_data: program_data_pda(),
            system_program: system_program::ID,
        })
        .args(vault::client::args::InitializeProtocolConfig { init_authority })
        .instruction();
    ctx.execute_instruction(ix, signers)
}

fn reset_init_authority(
    ctx: &mut VaultTestContext,
    new_authority: Pubkey,
    upgrade_authority: Pubkey,
    signers: &[&Keypair],
) -> TransactionResult {
    let ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::ResetInitAuthority {
            config: protocol_config_pda().0,
            upgrade_authority,
            program: vault::ID,
            program_data: program_data_pda(),
        })
        .args(vault::client::args::ResetInitAuthority { new_authority })
        .instruction();
    ctx.execute_instruction(ix, signers)
}

fn set_init_authority(
    ctx: &mut VaultTestContext,
    config: Pubkey,
    authority: Pubkey,
    new_authority: Pubkey,
    signers: &[&Keypair],
) -> TransactionResult {
    let ix = Program::new(vault::ID)
        .accounts(vault::client::accounts::SetInitAuthority {
            config,
            authority,
            new_authority,
        })
        .args(vault::client::args::SetInitAuthority {})
        .instruction();
    ctx.execute_instruction(ix, signers)
}
