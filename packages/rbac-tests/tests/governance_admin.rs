//! Tests for `rbac::set_vault_authority_admin`.

mod common;

use anchor_lang::Discriminator;
use common::*;
use rstest::rstest;

/// Rotation transfers admin privileges atomically.
#[rstest]
fn rotation_transfers_authority(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin,
    } = rbac_fixture;
    let grantee = Pubkey::new_unique();
    let pause_discriminator = vault::client::args::Pause::DISCRIMINATOR[0];

    let new_admin = rbac_backed_vault.rotate_vault_authority_admin(&original_admin);
    assert_eq!(
        rbac_backed_vault.vault_authority().admin,
        new_admin.pubkey()
    );

    // The previous admin's keypair can no longer authorise permission changes.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&original_admin, Pubkey::new_unique())
        .assert_anchor_error("Unauthorized");

    // The new admin can.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&new_admin, grantee)
        .assert_success();
    assert_eq!(
        rbac_backed_vault
            .vault_authority()
            .granted_authority(pause_discriminator),
        grantee
    );
}

#[rstest]
fn errors_on_wrong_current_admin(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin,
    } = rbac_fixture;
    let imposter = rbac_backed_vault.ctx.new_funded_keypair();
    let next_admin = rbac_backed_vault.ctx.new_funded_keypair();

    rbac_backed_vault
        .try_rotate_vault_authority_admin(&imposter, &next_admin)
        .assert_anchor_error("Unauthorized");

    // On-chain admin is unchanged
    assert_eq!(
        rbac_backed_vault.vault_authority().admin,
        original_admin.pubkey()
    );
}
