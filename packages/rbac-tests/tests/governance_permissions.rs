//! Tests for `rbac::set_vault_ix_permission`.

mod common;

use common::*;
use rstest::rstest;

/// A granted slot gates by signer identity: the grantee succeeds, anyone else
/// is rejected with `Unauthorized` (not `VaultIxPermissionNotSet`).
#[rstest]
fn grant_happy_path(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let alice = rbac_backed_vault.ctx.new_funded_keypair();
    let bob = rbac_backed_vault.ctx.new_funded_keypair();

    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        Pubkey::default()
    );

    // Pre-grant: alice's pause is rejected fail-closed.
    rbac_backed_vault
        .pause_vault(&alice, true, false)
        .assert_anchor_error("VaultIxPermissionNotSet");

    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, alice.pubkey())
        .assert_success();
    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        alice.pubkey()
    );

    // Post-grant: bob (non-grantee) is rejected with `Unauthorized`.
    rbac_backed_vault
        .pause_vault(&bob, true, false)
        .assert_anchor_error("Unauthorized");

    // Expire the blockhash so alice's now-valid tx isn't rejected as a
    // duplicate of the pre-grant attempt.
    rbac_backed_vault.ctx.svm.expire_blockhash();
    rbac_backed_vault
        .pause_vault(&alice, true, false)
        .assert_success();
    assert_eq!(rbac_backed_vault.vault().deposits_paused, 1);
}

#[rstest]
fn revoke_via_default_key(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let alice = rbac_backed_vault.ctx.new_funded_keypair();

    // Grant alice the pause slot, then prove she can actually use it.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, alice.pubkey())
        .assert_success();
    rbac_backed_vault
        .pause_vault(&alice, true, false)
        .assert_success();

    // Revoke by granting `Pubkey::default()` into the same slot.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, Pubkey::default())
        .assert_success();
    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        Pubkey::default()
    );

    // Alice's next pause attempt is rejected — back to fail-closed.
    // Expire the blockhash so the new tx isn't a duplicate of the earlier
    // (successful) one with the same params.
    rbac_backed_vault.ctx.svm.expire_blockhash();
    rbac_backed_vault
        .pause_vault(&alice, true, false)
        .assert_anchor_error("VaultIxPermissionNotSet");
}

#[rstest]
fn update_existing_slot(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let alice = Pubkey::new_unique();
    let bob = Pubkey::new_unique();

    for grantee in [alice, bob] {
        rbac_backed_vault
            .grant_as::<vault::client::args::Pause>(&admin, grantee)
            .assert_success();
    }

    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        bob
    );
}

#[rstest]
fn errors_on_non_admin_signer(rbac_fixture: RbacFixture) {
    let mut rbac_backed_vault = rbac_fixture.rbac_backed_vault;
    let imposter = rbac_backed_vault.ctx.new_funded_keypair();

    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&imposter, Pubkey::new_unique())
        .assert_anchor_error("Unauthorized");

    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        Pubkey::default()
    );
}

#[rstest]
fn errors_on_out_of_range_discriminator(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    rbac_backed_vault
        .grant_raw(&admin, 255, Pubkey::new_unique())
        .assert_anchor_error("InvalidVaultIxDiscriminator");
}

#[rstest]
fn multiple_grants_independent(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let alice = Pubkey::new_unique();
    let bob = Pubkey::new_unique();
    let compliance = Pubkey::new_unique();

    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, alice)
        .assert_success();
    rbac_backed_vault
        .grant_as::<vault::client::args::Resume>(&admin, bob)
        .assert_success();
    rbac_backed_vault
        .grant_as::<vault::client::args::EngageEmergencyStop>(&admin, compliance)
        .assert_success();

    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Pause>(),
        alice
    );
    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::Resume>(),
        bob
    );
    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::EngageEmergencyStop>(),
        compliance
    );
    assert_eq!(
        rbac_backed_vault.ix_authority_for::<vault::client::args::FreezeVtokenAccount>(),
        Pubkey::default()
    );
}
