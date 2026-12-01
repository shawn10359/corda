use anchor_lang::prelude::*;

use crate::error::RbacError;
use crate::state::VaultAuthority;

#[derive(Accounts)]
pub struct SetVaultIxPermission<'info> {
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

pub fn set_vault_ix_permission(
    ctx: Context<SetVaultIxPermission>,
    vault_ix_discriminator: u8,
    authority: Pubkey,
) -> Result<()> {
    require!(
        vault_ix_discriminator <= vault::MAX_INSTRUCTION_DISCRIMINATOR,
        RbacError::InvalidVaultIxDiscriminator,
    );
    ctx.accounts.vault_authority.load_mut()?.permissions[vault_ix_discriminator as usize] =
        authority;
    Ok(())
}
