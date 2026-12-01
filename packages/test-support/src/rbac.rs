//! Rbac program bindings plus PDA helpers.

use anchor_lang::prelude::Pubkey;

pub use program_clients::rbac::*;

pub fn vault_authority_pda(vault_pubkey: Pubkey) -> Pubkey {
    program_clients::rbac::vault_authority_pda(ID, vault_pubkey)
}
