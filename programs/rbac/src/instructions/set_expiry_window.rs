use anchor_lang::prelude::*;

use crate::error::RbacError;
use crate::state::VaultAuthority;

#[derive(Accounts)]
pub struct SetExpiryWindow<'info> {
    /// PDA at `[b"vault_authority", vault_authority.vault]`. Seeds reference
    /// the account's own stored `vault` field, so the client SDK cannot
    /// auto-resolve this — pass the address explicitly.
    #[account(
        mut,
        seeds = [VaultAuthority::SEED_PREFIX, vault_authority.load()?.vault.as_ref()],
        bump = vault_authority.load()?.bump,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    /// Must equal `vault_authority.admin`.
    #[account(constraint = admin.key() == vault_authority.load()?.admin @ RbacError::Unauthorized)]
    pub admin: Signer<'info>,
}

/// Changes the ceiling on how far ahead a proxied transaction's `expires_at` may
/// be set. `0` removes the ceiling. Takes effect on the next proxied call; already
/// signed transactions within the old window stay landable until they expire.
pub fn set_expiry_window(ctx: Context<SetExpiryWindow>, expiry_window_seconds: u32) -> Result<()> {
    ctx.accounts
        .vault_authority
        .load_mut()?
        .expiry_window_seconds = expiry_window_seconds;
    Ok(())
}
