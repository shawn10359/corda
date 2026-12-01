use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::events;
use crate::state::Vault;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ResumeParams {
    pub deposits: bool,
    pub redemptions: bool,
}

#[derive(Accounts)]
pub struct ResumeVault<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,
}

pub fn resume(ctx: Context<ResumeVault>, params: ResumeParams) -> Result<()> {
    require!(
        params.deposits || params.redemptions,
        VaultError::Unauthorized
    );

    let mut vault = ctx.accounts.vault.load_mut()?;

    if params.deposits {
        require!(vault.is_deposits_paused(), VaultError::DepositsNotPaused);
        vault.resume_deposits();
    }

    if params.redemptions {
        require!(
            vault.is_redemptions_paused(),
            VaultError::RedemptionsNotPaused
        );
        vault.resume_redemptions();
    }

    events::emit_vault_resumed(
        ctx.accounts.vault.key(),
        params.deposits,
        params.redemptions,
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}
