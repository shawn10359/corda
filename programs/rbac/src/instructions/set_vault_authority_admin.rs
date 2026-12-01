use anchor_lang::prelude::*;

use crate::error::RbacError;
use crate::state::VaultAuthority;

#[derive(Accounts)]
pub struct SetVaultAuthorityAdmin<'info> {
    /// PDA at `[b"vault_authority", vault_authority.vault]`. Seeds reference
    /// the account's own stored `vault` field, so the client SDK cannot
    /// auto-resolve this — pass the address explicitly.
    #[account(
        mut,
        seeds = [VaultAuthority::SEED_PREFIX, vault_authority.load()?.vault.as_ref()],
        bump = vault_authority.load()?.bump,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    /// Current admin. Must equal `vault_authority.admin`.
    #[account(constraint = admin.key() == vault_authority.load()?.admin @ RbacError::Unauthorized)]
    pub admin: Signer<'info>,

    /// Incoming admin. Signs to prove the key is reachable; written to
    /// `vault_authority.admin`.
    pub new_admin: Signer<'info>,
}

pub fn set_vault_authority_admin(ctx: Context<SetVaultAuthorityAdmin>) -> Result<()> {
    ctx.accounts.vault_authority.load_mut()?.admin = ctx.accounts.new_admin.key();
    Ok(())
}
