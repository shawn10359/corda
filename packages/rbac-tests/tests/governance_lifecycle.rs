mod common;

use anchor_lang::Discriminator;
use common::*;
use rstest::rstest;

/// Full governance lifecycle: grant, admin rotation, and revoke.
#[rstest]
fn full_governance_lifecycle(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin,
    } = rbac_fixture;
    let alice = rbac_backed_vault.ctx.new_funded_keypair();
    let bob = rbac_backed_vault.ctx.new_funded_keypair();
    let pause_discriminator = vault::client::args::Pause::DISCRIMINATOR[0];

    // 1. original_admin grants pause to alice; alice pauses.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&original_admin, alice.pubkey())
        .assert_success();
    rbac_backed_vault
        .pause_vault(&alice, true, true)
        .assert_success();
    let vault = rbac_backed_vault.vault();
    assert_eq!(vault.deposits_paused, 1);
    assert_eq!(vault.redemptions_paused, 1);

    // 2. Rotate original_admin → new_admin.
    let new_admin = rbac_backed_vault.rotate_vault_authority_admin(&original_admin);

    // 3. new_admin grants resume to bob; bob resumes.
    rbac_backed_vault
        .grant_as::<vault::client::args::Resume>(&new_admin, bob.pubkey())
        .assert_success();
    rbac_backed_vault
        .resume_vault(&bob, true, true)
        .assert_success();
    let vault = rbac_backed_vault.vault();
    assert_eq!(vault.deposits_paused, 0);
    assert_eq!(vault.redemptions_paused, 0);

    // 4. new_admin revokes alice's pause slot.
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&new_admin, Pubkey::default())
        .assert_success();

    // 5. Alice's next pause attempt fails — back to fail-closed.
    rbac_backed_vault
        .pause_vault(&alice, true, false)
        .assert_anchor_error("VaultIxPermissionNotSet");

    assert_eq!(
        rbac_backed_vault
            .vault_authority()
            .granted_authority(pause_discriminator),
        Pubkey::default()
    );
}
