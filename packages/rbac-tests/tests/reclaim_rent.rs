//! Tests for `rbac::reclaim_rent`.

mod common;

use common::*;
use rstest::rstest;

/// Lamports accumulated on the `vault_authority` PDA above the rent-exempt
/// minimum get drained to the configured `rent_destination`; the PDA's
/// balance lands exactly at rent-exempt minimum.
#[rstest]
fn reclaim_drains_excess_to_destination(rbac_fixture: RbacFixture) {
    let mut rbac_backed_vault = rbac_fixture.rbac_backed_vault;
    let extra_lamports: u64 = 5_000_000_000;
    let rent_destination = rbac_backed_vault.vault_authority().rent_destination;

    // Simulate close-rent accumulation on the vault_authority PDA.
    let pda = rbac_backed_vault.vault_authority_pubkey;
    let mut account = rbac_backed_vault.ctx.svm.get_account(&pda).unwrap();
    let original_balance = account.lamports;
    account.lamports += extra_lamports;
    rbac_backed_vault.ctx.svm.set_account(pda, account).unwrap();

    let dest_before_balance = rbac_backed_vault
        .ctx
        .svm
        .get_account(&rent_destination)
        .map(|a| a.lamports)
        .unwrap_or(0);

    // Permissionless: no signer required beyond the tx payer.
    let payer = rbac_backed_vault.ctx.new_funded_keypair();
    reclaim_rent(&mut rbac_backed_vault, rent_destination, &payer).assert_success();

    let pda_after = rbac_backed_vault.ctx.svm.get_account(&pda).unwrap();
    assert_eq!(pda_after.lamports, original_balance);
    let dest_after_balance = rbac_backed_vault
        .ctx
        .svm
        .get_account(&rent_destination)
        .map(|a| a.lamports)
        .unwrap_or(0);
    assert_eq!(dest_after_balance - dest_before_balance, extra_lamports);
}

#[rstest]
fn reclaim_is_noop_when_no_excess(rbac_fixture: RbacFixture) {
    let mut rbac_backed_vault = rbac_fixture.rbac_backed_vault;
    let rent_destination = rbac_backed_vault.vault_authority().rent_destination;
    let pda = rbac_backed_vault.vault_authority_pubkey;
    let pda_before = rbac_backed_vault
        .ctx
        .svm
        .get_account(&pda)
        .unwrap()
        .lamports;
    let dest_before = rbac_backed_vault
        .ctx
        .svm
        .get_account(&rent_destination)
        .map(|a| a.lamports)
        .unwrap_or(0);

    let payer = rbac_backed_vault.ctx.new_funded_keypair();
    reclaim_rent(&mut rbac_backed_vault, rent_destination, &payer).assert_success();

    let pda_after = rbac_backed_vault
        .ctx
        .svm
        .get_account(&pda)
        .unwrap()
        .lamports;
    let dest_after = rbac_backed_vault
        .ctx
        .svm
        .get_account(&rent_destination)
        .map(|a| a.lamports)
        .unwrap_or(0);
    assert_eq!(pda_after, pda_before);
    assert_eq!(dest_after, dest_before);
}

#[rstest]
fn reclaim_rejects_wrong_destination(rbac_fixture: RbacFixture) {
    let mut rbac_backed_vault = rbac_fixture.rbac_backed_vault;
    let wrong_destination = Keypair::new().pubkey();
    let payer = rbac_backed_vault.ctx.new_funded_keypair();

    reclaim_rent(&mut rbac_backed_vault, wrong_destination, &payer)
        .assert_anchor_error("ConstraintAddress");
}

#[rstest]
fn set_rent_destination_rotates(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let new_destination = Pubkey::new_unique();

    set_rent_destination(&mut rbac_backed_vault, &admin, new_destination).assert_success();

    assert_eq!(
        rbac_backed_vault.vault_authority().rent_destination,
        new_destination
    );
}

#[rstest]
fn set_rent_destination_errors_on_non_admin(rbac_fixture: RbacFixture) {
    let mut rbac_backed_vault = rbac_fixture.rbac_backed_vault;
    let imposter = rbac_backed_vault.ctx.new_funded_keypair();
    let original = rbac_backed_vault.vault_authority().rent_destination;

    set_rent_destination(&mut rbac_backed_vault, &imposter, Pubkey::new_unique())
        .assert_anchor_error("Unauthorized");

    assert_eq!(
        rbac_backed_vault.vault_authority().rent_destination,
        original
    );
}

fn reclaim_rent(
    vault: &mut RbacBackedVault,
    rent_destination: Pubkey,
    payer: &Keypair,
) -> TransactionResult {
    let ix = reclaim_rent_ix(vault.vault_authority_pubkey, rent_destination);
    vault.ctx.execute_instruction(ix, &[payer])
}

fn set_rent_destination(
    vault: &mut RbacBackedVault,
    admin: &Keypair,
    new_destination: Pubkey,
) -> TransactionResult {
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::SetRentDestination {
            vault_authority: vault.vault_authority_pubkey,
            admin: admin.pubkey(),
        },
        rbac::client::args::SetRentDestination { new_destination },
        &[admin],
    )
}
