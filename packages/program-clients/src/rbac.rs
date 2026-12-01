use std::num::NonZeroU32;

use anchor_lang::prelude::Pubkey;
use anchor_lang::{self, declare_program};

declare_program!(rbac);

/// The IDL the bindings above were generated from, verbatim. Compare it
/// against what a deployment actually has to catch a client built for a
/// different interface than the one deployed.
pub const IDL: &str = include_str!("../idls/rbac.json");

pub use rbac::*;

impl accounts::VaultAuthority {
    /// How far ahead a proxied call's `expires_at` may be dated, or `None` when uncapped.
    pub fn expiry_window_seconds(&self) -> Option<NonZeroU32> {
        NonZeroU32::new(self.expiry_window_seconds)
    }

    /// The address the vault instruction with `vault_discriminator` is granted to, or
    /// `Pubkey::default()` when it is granted to nobody.
    pub fn granted_authority(&self, vault_discriminator: u8) -> Pubkey {
        // The rbac program fails to build if a vault discriminator falls outside this table.
        self.permissions[usize::from(vault_discriminator)]
    }
}

pub fn vault_authority_pda(program_id: Pubkey, vault: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"vault_authority", vault.as_ref()], &program_id).0
}
