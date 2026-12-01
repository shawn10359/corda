//! Tests for `rbac::bind_vault` (atomic VaultAuthority init + CPI to
//! `vault::set_authority`).

mod common;

use anchor_lang::Discriminator;
use bytemuck::Zeroable;
use common::*;
use rstest::rstest;
use test_support::svm::Account;
use vault_core::state::Vault;

#[rstest]
fn happy_path(mut ctx: RbacTestContext) {
    let deployer = ctx.new_funded_keypair();
    let admin = Keypair::new();
    let vault_key = Pubkey::new_unique();
    let vault_authority_key = vault_authority_pda(vault_key);

    write_vault_with_authority(&mut ctx, vault_key, deployer.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &deployer,
        &deployer,
        &admin,
    )
    .assert_success();

    // PDA initialised with admin + zeroed permissions.
    let vault_authority: rbac::accounts::VaultAuthority = ctx.get_account(&vault_authority_key);
    assert_eq!(vault_authority.vault, vault_key);
    assert_eq!(vault_authority.admin, admin.pubkey());
    for slot in vault_authority.permissions.iter() {
        assert_eq!(
            *slot,
            Pubkey::default(),
            "permissions must start fail-closed"
        );
    }

    // Vault rebound to the RBAC PDA in the same tx.
    let vault = ctx.read_vault(vault_key);
    assert_eq!(vault.authority, vault_authority_key);
}

#[rstest]
fn errors_on_wrong_bootstrap_signer(mut ctx: RbacTestContext) {
    let real_authority = ctx.new_funded_keypair();
    let wrong_signer = ctx.new_funded_keypair();
    let admin = Keypair::new();
    let vault_key = Pubkey::new_unique();
    let vault_authority_key = vault_authority_pda(vault_key);

    // Vault's authority is real_authority; tx is signed by wrong_signer.
    write_vault_with_authority(&mut ctx, vault_key, real_authority.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &wrong_signer,
        &wrong_signer,
        &admin,
    )
    .assert_anchor_error("Unauthorized");
}

#[rstest]
fn allows_bootstrap_and_admin_to_be_same_key(mut ctx: RbacTestContext) {
    let solo = ctx.new_funded_keypair();
    let vault_key = Pubkey::new_unique();
    let vault_authority_key = vault_authority_pda(vault_key);

    write_vault_with_authority(&mut ctx, vault_key, solo.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &solo,
        &solo,
        &solo,
    )
    .assert_success();

    let vault_authority: rbac::accounts::VaultAuthority = ctx.get_account(&vault_authority_key);
    assert_eq!(vault_authority.admin, solo.pubkey());
}

#[rstest]
fn accepts_a_payer_separate_from_bootstrap_and_admin(mut ctx: RbacTestContext) {
    let payer = ctx.new_funded_keypair();
    let bootstrap = Keypair::new();
    let admin = Keypair::new();
    let vault_key = Pubkey::new_unique();
    let vault_authority_key = vault_authority_pda(vault_key);

    write_vault_with_authority(&mut ctx, vault_key, bootstrap.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &payer,
        &bootstrap,
        &admin,
    )
    .assert_success();

    let vault_authority: rbac::accounts::VaultAuthority = ctx.get_account(&vault_authority_key);
    assert_eq!(vault_authority.admin, admin.pubkey());
}

#[rstest]
fn errors_on_double_bind(mut ctx: RbacTestContext) {
    let deployer = ctx.new_funded_keypair();
    let admin = Keypair::new();
    let vault_key = Pubkey::new_unique();
    let vault_authority_key = vault_authority_pda(vault_key);

    write_vault_with_authority(&mut ctx, vault_key, deployer.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &deployer,
        &deployer,
        &admin,
    )
    .assert_success();
    // PDA already exists; Anchor's `init` short-circuits.
    bind_vault(
        &mut ctx,
        vault_key,
        vault_authority_key,
        &deployer,
        &deployer,
        &admin,
    )
    .assert_failure();
}

#[rstest]
fn errors_on_non_canonical_vault_authority(mut ctx: RbacTestContext) {
    let deployer = ctx.new_funded_keypair();
    let admin = Keypair::new();
    let vault_key = Pubkey::new_unique();
    // Any address that is not `vault_key`'s vault authority PDA.
    let bogus_vault_authority = Pubkey::new_unique();

    write_vault_with_authority(&mut ctx, vault_key, deployer.pubkey());

    bind_vault(
        &mut ctx,
        vault_key,
        bogus_vault_authority,
        &deployer,
        &deployer,
        &admin,
    )
    .assert_anchor_error("ConstraintSeeds");
}

/// Write a minimal `Vault` account at `vault_pubkey` with only `authority`
/// set; all other fields are zero. Lets these `bind_vault` tests exercise
/// the bind path without first running `vault::initialize_vault`.
fn write_vault_with_authority(ctx: &mut RbacTestContext, vault_pubkey: Pubkey, authority: Pubkey) {
    let mut vault = Vault::zeroed();
    vault.authority = authority;

    let mut data = Vec::with_capacity(Vault::DISCRIMINATOR.len() + size_of::<Vault>());
    data.extend_from_slice(Vault::DISCRIMINATOR);
    data.extend_from_slice(bytemuck::bytes_of(&vault));

    ctx.svm
        .set_account(
            vault_pubkey,
            Account {
                lamports: 1_000_000_000,
                data,
                owner: vault::ID,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
}

fn bind_vault(
    ctx: &mut RbacTestContext,
    vault_key: Pubkey,
    vault_authority_key: Pubkey,
    payer: &Keypair,
    bootstrap: &Keypair,
    admin: &Keypair,
) -> TransactionResult {
    let mut signers = vec![payer];
    if bootstrap.pubkey() != payer.pubkey() {
        signers.push(bootstrap);
    }
    if admin.pubkey() != payer.pubkey() && admin.pubkey() != bootstrap.pubkey() {
        signers.push(admin);
    }
    let ix = bind_vault_ix(
        vault_authority_key,
        vault_key,
        payer.pubkey(),
        bootstrap.pubkey(),
        admin.pubkey(),
    );
    ctx.execute_instruction(ix, &signers)
}
