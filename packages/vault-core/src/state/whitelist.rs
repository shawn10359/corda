use anchor_lang::prelude::*;

/// Marker PDA: existence indicates the owner is whitelisted for this vault's
/// vToken. Existence is the whitelist signal; the only stored datum is the PDA
/// bump, kept so readers can validate the PDA without re-deriving it.
#[account]
#[derive(InitSpace)]
pub struct VaultWhitelistEntry {
    pub bump: u8,
}

impl VaultWhitelistEntry {
    pub const SEED_PREFIX: &'static [u8] = b"vault_whitelist_entry";
}
