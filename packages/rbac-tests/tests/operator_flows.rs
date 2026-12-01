//! End-to-end tests that drive vault ix through their rbac proxies against
//! a real `initialize_vault` setup (full mints + ATAs, no synthetic-vault
//! shortcut). Each test grants the relevant permission slot then exercises
//! the gated path.

mod common;

use anchor_lang::solana_program::clock::Clock;
use common::*;
use litesvm_token::spl_token;
use rstest::rstest;

/// Granting `freeze_vtoken_account` + `thaw_vtoken_account` to a compliance
/// role lets that role flip the SPL `is_frozen` bit on any vToken account,
/// regardless of whitelist status.
#[rstest]
fn freeze_thaw_via_compliance_grant(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let vtoken_mint = rbac_backed_vault.vault().vtoken_mint;
    let compliance = rbac_backed_vault.ctx.new_funded_keypair();

    // A stranger's vToken account — never whitelisted; freeze still applies.
    let stranger = rbac_backed_vault.ctx.new_funded_keypair();
    let stranger_token_account = rbac_backed_vault
        .ctx
        .new_token_account(&stranger, &vtoken_mint);
    assert!(!rbac_backed_vault
        .ctx
        .get_spl_account(stranger_token_account)
        .is_frozen());

    // Grant both slots to the compliance role.
    rbac_backed_vault
        .grant_as::<vault::client::args::FreezeVtokenAccount>(&admin, compliance.pubkey())
        .assert_success();
    rbac_backed_vault
        .grant_as::<vault::client::args::ThawVtokenAccount>(&admin, compliance.pubkey())
        .assert_success();

    // Compliance freezes the stranger's account.
    freeze_vtoken_account(&mut rbac_backed_vault, &compliance, stranger_token_account)
        .assert_success();
    assert!(rbac_backed_vault
        .ctx
        .get_spl_account(stranger_token_account)
        .is_frozen());

    // Compliance thaws it back.
    thaw_vtoken_account(&mut rbac_backed_vault, &compliance, stranger_token_account)
        .assert_success();
    assert!(!rbac_backed_vault
        .ctx
        .get_spl_account(stranger_token_account)
        .is_frozen());
}

#[rstest]
fn whitelist_add_remove_via_admin_grant(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let vtoken_mint = rbac_backed_vault.vault().vtoken_mint;
    let whitelist_admin = rbac_backed_vault.ctx.new_funded_keypair();
    let payer = rbac_backed_vault.ctx.new_funded_keypair();
    let investor = Keypair::new();
    let (whitelist_entry, _) = whitelist_entry_pda(vtoken_mint, investor.pubkey());

    // Grant both slots to whitelist_admin.
    rbac_backed_vault
        .grant_as::<vault::client::args::AddToVtokenWhitelist>(&admin, whitelist_admin.pubkey())
        .assert_success();
    rbac_backed_vault
        .grant_as::<vault::client::args::RemoveFromVtokenWhitelist>(
            &admin,
            whitelist_admin.pubkey(),
        )
        .assert_success();

    // Whitelist add.
    add_to_vtoken_whitelist(
        &mut rbac_backed_vault,
        &whitelist_admin,
        &payer,
        investor.pubkey(),
    )
    .assert_success();
    assert!(rbac_backed_vault
        .ctx
        .svm
        .get_account(&whitelist_entry)
        .is_some());

    // Whitelist remove — closes the PDA; close-rent flows to the
    // vault_authority PDA (drained via `rbac::reclaim_rent`).
    remove_from_vtoken_whitelist(&mut rbac_backed_vault, &whitelist_admin, investor.pubkey())
        .assert_success();
    // Anchor's `close` zeroes the account and reassigns to the system program;
    // the lamport balance drops to zero.
    let after = rbac_backed_vault.ctx.svm.get_account(&whitelist_entry);
    assert!(
        after.is_none() || after.unwrap().lamports == 0,
        "whitelist entry should be closed after remove",
    );
}

/// Every rbac proxy carries a signed `expires_at` the program checks against
/// the clock. A durable-nonce (custody) transaction has no blockhash expiry, so
/// this deadline is the only thing stopping a stale, still-authorized approval
/// from landing later: a call whose deadline already passed is rejected with
/// `TransactionExpired`, while an in-window one goes through unchanged.
#[rstest]
fn proxy_rejects_expired_transaction(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let pauser = rbac_backed_vault.ctx.new_funded_keypair();

    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, pauser.pubkey())
        .assert_success();

    let now = rbac_backed_vault
        .ctx
        .svm
        .get_sysvar::<Clock>()
        .unix_timestamp;

    // Deadline already passed → rejected; the vault stays unpaused.
    pause_with_expiry(&mut rbac_backed_vault, &pauser, now - 1)
        .assert_anchor_error("TransactionExpired");
    assert_eq!(rbac_backed_vault.vault().deposits_paused, 0);

    // Same call, in-window deadline → succeeds.
    pause_with_expiry(&mut rbac_backed_vault, &pauser, now + 3600).assert_success();
    assert_ne!(rbac_backed_vault.vault().deposits_paused, 0);
}

/// `vault_authority.expiry_window_seconds` caps how far ahead a proxied
/// `expires_at` may be set. `0` — what `bind_vault` is given here — means uncapped.
#[rstest]
fn expiry_window_bounds_how_far_ahead_expires_at_may_be_set(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;
    let operator = rbac_backed_vault.ctx.new_funded_keypair();

    for granted in [
        rbac_backed_vault.grant_as::<vault::client::args::Pause>(&admin, operator.pubkey()),
        rbac_backed_vault.grant_as::<vault::client::args::Resume>(&admin, operator.pubkey()),
    ] {
        granted.assert_success();
    }

    // Uncapped to begin with: even a never-expires deadline is admitted.
    assert_eq!(rbac_backed_vault.vault_authority().expiry_window_seconds, 0);
    pause_with_expiry(&mut rbac_backed_vault, &operator, NEVER_EXPIRES).assert_success();
    assert_ne!(rbac_backed_vault.vault().deposits_paused, 0);

    // An operator holding every proxy grant still cannot retune its own ceiling —
    // the setter is admin-gated and deliberately not proxied.
    set_expiry_window(&mut rbac_backed_vault, &operator, 3600).assert_anchor_error("Unauthorized");

    set_expiry_window(&mut rbac_backed_vault, &admin, 3600).assert_success();
    assert_eq!(
        rbac_backed_vault.vault_authority().expiry_window_seconds,
        3600
    );

    let now = rbac_backed_vault
        .ctx
        .svm
        .get_sysvar::<Clock>()
        .unix_timestamp;

    // Past the ceiling → rejected before the CPI, so the vault is untouched.
    resume_with_expiry(&mut rbac_backed_vault, &operator, now + 7_200)
        .assert_anchor_error("ExpiryTooFarInFuture");
    assert_ne!(
        rbac_backed_vault.vault().deposits_paused,
        0,
        "a rejected proxy must not have reached the vault"
    );

    // Within the ceiling → admitted.
    resume_with_expiry(&mut rbac_backed_vault, &operator, now + 60).assert_success();
    assert_eq!(rbac_backed_vault.vault().deposits_paused, 0);
}

fn pause_with_expiry(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    expires_at: i64,
) -> TransactionResult {
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::Pause {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: signer.pubkey(),
            vault_program: vault::ID,
        },
        rbac::client::args::Pause {
            params: rbac::types::PauseParams {
                deposits: true,
                redemptions: false,
            },
            expires_at,
        },
        &[signer],
    )
}

fn resume_with_expiry(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    expires_at: i64,
) -> TransactionResult {
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::Resume {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: signer.pubkey(),
            vault_program: vault::ID,
        },
        rbac::client::args::Resume {
            params: rbac::types::ResumeParams {
                deposits: true,
                redemptions: false,
            },
            expires_at,
        },
        &[signer],
    )
}

fn set_expiry_window(
    vault: &mut RbacBackedVault,
    admin: &Keypair,
    expiry_window_seconds: u32,
) -> TransactionResult {
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::SetExpiryWindow {
            vault_authority: vault.vault_authority_pubkey,
            admin: admin.pubkey(),
        },
        rbac::client::args::SetExpiryWindow {
            expiry_window_seconds,
        },
        &[admin],
    )
}

fn freeze_vtoken_account(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    target_vtoken: Pubkey,
) -> TransactionResult {
    let vtoken_mint = vault.vault().vtoken_mint;
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::FreezeVtokenAccount {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: signer.pubkey(),
            vault_program: vault::ID,
            vtoken_mint,
            target_vtoken,
            token_program: spl_token::ID,
        },
        rbac::client::args::FreezeVtokenAccount {
            expires_at: NEVER_EXPIRES,
        },
        &[signer],
    )
}

fn thaw_vtoken_account(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    target_vtoken: Pubkey,
) -> TransactionResult {
    let vtoken_mint = vault.vault().vtoken_mint;
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::ThawVtokenAccount {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: signer.pubkey(),
            vault_program: vault::ID,
            vtoken_mint,
            target_vtoken,
            token_program: spl_token::ID,
        },
        rbac::client::args::ThawVtokenAccount {
            expires_at: NEVER_EXPIRES,
        },
        &[signer],
    )
}

fn add_to_vtoken_whitelist(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    payer: &Keypair,
    owner: Pubkey,
) -> TransactionResult {
    let vtoken_mint = vault.vault().vtoken_mint;
    let ix = add_to_vtoken_whitelist_ix(
        vault.vault_authority_pubkey,
        vault.vault_pubkey,
        signer.pubkey(),
        payer.pubkey(),
        vtoken_mint,
        owner,
    );
    vault.ctx.execute_instruction(ix, &[signer, payer])
}

fn remove_from_vtoken_whitelist(
    vault: &mut RbacBackedVault,
    signer: &Keypair,
    owner: Pubkey,
) -> TransactionResult {
    let vtoken_mint = vault.vault().vtoken_mint;
    let (whitelist_entry, _) = whitelist_entry_pda(vtoken_mint, owner);
    vault.ctx.execute_rbac_ix(
        rbac::client::accounts::RemoveFromVtokenWhitelist {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: signer.pubkey(),
            vault_program: vault::ID,
            vtoken_mint,
            whitelist_entry,
        },
        rbac::client::args::RemoveFromVtokenWhitelist {
            owner,
            expires_at: NEVER_EXPIRES,
        },
        &[signer],
    )
}

/// A custody-signed proxy is built as a durable-nonce transaction so the signing
/// round-trip can't outlive a blockhash. The nonce is what makes those signed bytes
/// **single-use**: landing the transaction advances the nonce, retiring the value
/// its `recent_blockhash` was set to.
///
/// This covers the on-chain half of that claim — the curator backend's
/// `nonce_transaction_advances_first_and_uses_the_stored_nonce` pins that it emits
/// exactly this shape (`AdvanceNonceAccount` first, stored nonce as the blockhash).
///
/// The last step is the load-bearing one. Replaying identical bytes can be refused
/// merely because the signature was already seen, which proves nothing about the
/// nonce — so a transaction with *different* payload (hence a different signature)
/// is also sent against the retired nonce, and its failure is asserted to be
/// `BlockhashNotFound` specifically. Both guards matter: the differing signature
/// rules out duplicate-signature detection, and the error-kind assertion rules out
/// the vault rejecting the call for its own reasons.
#[rstest]
fn durable_nonce_proxy_lands_once_then_the_nonce_is_spent(rbac_fixture: RbacFixture) {
    let RbacFixture {
        mut rbac_backed_vault,
        original_admin: admin,
    } = rbac_fixture;

    // The custody wallet: holds the Pause grant and authorizes the nonce.
    let custody = rbac_backed_vault.ctx.new_funded_keypair();
    rbac_backed_vault
        .grant_as::<vault::client::args::Pause>(&admin, custody.pubkey())
        .assert_success();

    let nonce_account = create_nonce_account(&mut rbac_backed_vault, &custody);

    // A nonce holds a value derived from an *earlier* blockhash, so age the chain;
    // otherwise the stored nonce equals the one the current blockhash derives and
    // the runtime sees nothing to advance.
    rbac_backed_vault.ctx.svm.expire_blockhash();

    let nonce_before = stored_nonce(&rbac_backed_vault, nonce_account);
    let signed = build_nonce_proxy_tx(
        &rbac_backed_vault,
        &custody,
        nonce_account,
        nonce_before,
        false,
    );

    // Lands, and the proxy it carried took effect.
    rbac_backed_vault
        .ctx
        .svm
        .send_transaction(signed.clone())
        .expect("durable-nonce proxy should land");
    assert_ne!(
        rbac_backed_vault.vault().deposits_paused,
        0,
        "the pause carried by the nonce transaction should have applied"
    );

    // Landing advanced the nonce: the value the signed bytes reference is retired.
    let nonce_after = stored_nonce(&rbac_backed_vault, nonce_account);
    assert_ne!(
        nonce_before, nonce_after,
        "landing the transaction must advance the nonce"
    );

    // Replaying the exact bytes fails.
    rbac_backed_vault
        .ctx
        .svm
        .send_transaction(signed.clone())
        .expect_err("the same signed bytes must not land twice");

    // A different transaction on the retired nonce also fails. Different payload, so
    // a different signature — this can only be the spent nonce being refused.
    let different = build_nonce_proxy_tx(
        &rbac_backed_vault,
        &custody,
        nonce_account,
        nonce_before,
        true,
    );
    assert_ne!(
        signed.signatures[0], different.signatures[0],
        "the second transaction must differ, or this only re-tests signature dedup"
    );
    let failure = rbac_backed_vault
        .ctx
        .svm
        .send_transaction(different)
        .expect_err("a different transaction on the spent nonce must not land either");
    // Assert the *reason*, not just that it failed: anything else (a vault error, a
    // duplicate signature) would mean this test wasn't exercising the nonce at all.
    assert_eq!(
        failure.err,
        solana_transaction_error::TransactionError::BlockhashNotFound,
        "must be refused for the spent nonce, not for an unrelated reason"
    );
}

/// Create + initialize a durable-nonce account authorized by `authority`.
fn create_nonce_account(vault: &mut RbacBackedVault, authority: &Keypair) -> Pubkey {
    use anchor_lang::solana_program::system_instruction;

    let nonce = Keypair::new();
    let lamports = vault
        .ctx
        .svm
        .minimum_balance_for_rent_exemption(solana_nonce::state::State::size());
    let ixs = system_instruction::create_nonce_account(
        &authority.pubkey(),
        &nonce.pubkey(),
        &authority.pubkey(),
        lamports,
    );
    let tx = test_support::svm::Transaction::new_signed_with_payer(
        &ixs,
        Some(&authority.pubkey()),
        &[authority, &nonce],
        vault.ctx.svm.latest_blockhash(),
    );
    vault
        .ctx
        .svm
        .send_transaction(tx)
        .expect("nonce account should initialize");
    nonce.pubkey()
}

/// The nonce currently stored in `nonce_account`.
fn stored_nonce(vault: &RbacBackedVault, nonce_account: Pubkey) -> solana_hash::Hash {
    let account = vault
        .ctx
        .svm
        .get_account(&nonce_account)
        .expect("nonce account exists");
    let versions: solana_nonce::versions::Versions =
        bincode::deserialize(&account.data).expect("nonce account decodes");
    match versions.state() {
        solana_nonce::state::State::Initialized(data) => *data.durable_nonce.as_hash(),
        solana_nonce::state::State::Uninitialized => panic!("nonce account is uninitialized"),
    }
}

/// The shape the curator backend emits for a custodied instruction:
/// `AdvanceNonceAccount` first, then the proxy, with the stored nonce standing in
/// for a recent blockhash. `redemptions` varies the payload so callers can build
/// two transactions that differ in signature.
fn build_nonce_proxy_tx(
    vault: &RbacBackedVault,
    custody: &Keypair,
    nonce_account: Pubkey,
    nonce: solana_hash::Hash,
    redemptions: bool,
) -> test_support::svm::Transaction {
    use anchor_lang::solana_program::system_instruction;

    let proxy = Program::new(rbac::ID)
        .accounts(rbac::client::accounts::Pause {
            vault_authority: vault.vault_authority_pubkey,
            vault: vault.vault_pubkey,
            signer: custody.pubkey(),
            vault_program: vault::ID,
        })
        .args(rbac::client::args::Pause {
            params: rbac::types::PauseParams {
                deposits: true,
                redemptions,
            },
            expires_at: NEVER_EXPIRES,
        })
        .instruction();

    test_support::svm::Transaction::new_signed_with_payer(
        &[
            system_instruction::advance_nonce_account(&nonce_account, &custody.pubkey()),
            proxy,
        ],
        Some(&custody.pubkey()),
        &[custody],
        nonce,
    )
}
