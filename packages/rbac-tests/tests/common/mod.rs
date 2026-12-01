//! Shared test fixtures and instruction builders for RBAC tests.

// Each test binary (`tests/*.rs`) is its own crate and only sees
// the subset of helpers it references — anything used by a sibling test
// binary looks dead from here. Suppress en masse rather than per-item.
#![allow(dead_code, unused_imports)]

use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_program;
use anchor_lang::{InstructionData, ToAccountMetas};

pub use test_support::oracle_wrapper::{self, oracle_wrapper_pda, price_feed_pda};
pub use test_support::svm::{Keypair, Program, Pubkey, Signer, TransactionResult};
// initialize_local_mode / update_token_price only exist in the `local-mode`
// build's interface, which is the one these tests deploy.
pub use test_support::oracle_wrapper_local as oracle_local;
pub use test_support::rbac::{self, vault_authority_pda};
pub use test_support::vault::{
    self, fee_escrow_pda, investment_proposal_pda, protocol_config_pda, redemption_proposal_pda,
    vault_pda, whitelist_entry_pda, ProtocolConfig, Vault,
};
pub use test_support::ResultErrorExt;

mod rbac_test_context;
mod rbac_vault;
mod validator_session;

pub use rbac_test_context::*;
pub use rbac_vault::*;
pub use validator_session::ValidatorSession;

/// The localnet ids from `Anchor.toml`, which is what these tests deploy.
/// `protocol_setup` takes ids as a parameter because a devnet deploy mints its
/// own.
pub const PROGRAM_IDS: protocol_setup::ProgramIds =
    protocol_setup::ProgramIds::new(vault::ID, rbac::ID, oracle_wrapper::ID);

/// Far-future expiry (unix seconds) for rbac proxy calls in tests. Every proxy
/// now takes a signed `expires_at` the program checks against the clock; tests
/// that aren't specifically exercising expiry pass this so the guard always
/// admits the call.
pub const NEVER_EXPIRES: i64 = i64::MAX;

/// Build the rbac `ReclaimRent` instruction. Shared by the LiteSVM unit
/// tests and the validator integration tests so the account layout
/// lives in exactly one place.
pub fn reclaim_rent_ix(vault_authority: Pubkey, rent_destination: Pubkey) -> Instruction {
    Instruction {
        program_id: rbac::ID,
        accounts: rbac::client::accounts::ReclaimRent {
            vault_authority,
            rent_destination,
        }
        .to_account_metas(None),
        data: rbac::client::args::ReclaimRent {}.data(),
    }
}

/// Build the rbac `BindVault` instruction. Hands authority over the vault
/// from `bootstrap` to `admin`, with `payer` funding the RBAC PDA.
/// `vault_authority` is passed rather than derived so tests can probe a wrong
/// PDA.
pub fn bind_vault_ix(
    vault_authority: Pubkey,
    vault: Pubkey,
    payer: Pubkey,
    bootstrap: Pubkey,
    admin: Pubkey,
) -> Instruction {
    let mut ix =
        protocol_setup::rbac::bind_vault_ix(&PROGRAM_IDS, vault, payer, bootstrap, admin, 0);
    let derived = PROGRAM_IDS.vault_authority_pda(vault);
    for account in &mut ix.accounts {
        if account.pubkey == derived {
            account.pubkey = vault_authority;
        }
    }
    ix
}

/// Build the rbac `SetVaultIxPermission` instruction. Grants `authority`
/// permission to invoke the vault instruction identified by `discriminator`.
pub fn set_vault_ix_permission_ix(
    vault_authority: Pubkey,
    admin: Pubkey,
    discriminator: u8,
    authority: Pubkey,
) -> Instruction {
    protocol_setup::rbac::set_vault_ix_permission_ix(
        &PROGRAM_IDS,
        vault_authority,
        admin,
        discriminator,
        authority,
    )
}

/// Build the rbac `AddToVtokenWhitelist` instruction. The `whitelist_entry`
/// PDA is derived from `vtoken_mint` and `owner`.
pub fn add_to_vtoken_whitelist_ix(
    vault_authority: Pubkey,
    vault: Pubkey,
    signer: Pubkey,
    payer: Pubkey,
    vtoken_mint: Pubkey,
    owner: Pubkey,
) -> Instruction {
    let (whitelist_entry, _) = whitelist_entry_pda(vtoken_mint, owner);
    Instruction {
        program_id: rbac::ID,
        accounts: rbac::client::accounts::AddToVtokenWhitelist {
            vault_authority,
            vault,
            signer,
            vault_program: vault::ID,
            payer,
            vtoken_mint,
            whitelist_entry,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: rbac::client::args::AddToVtokenWhitelist {
            owner,
            expires_at: NEVER_EXPIRES,
        }
        .data(),
    }
}
