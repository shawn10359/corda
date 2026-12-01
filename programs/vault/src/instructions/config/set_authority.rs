use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::state::Vault;

#[derive(Accounts)]
pub struct SetAuthority<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    pub new_authority: Signer<'info>,
}

pub fn set_authority(ctx: Context<SetAuthority>) -> Result<()> {
    let mut vault = ctx.accounts.vault.load_mut()?;
    vault.authority = ctx.accounts.new_authority.key();
    Ok(())
}
