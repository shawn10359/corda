use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::events;
use crate::state::Vault;

#[derive(Accounts)]
pub struct EngageEmergencyStop<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::EmergencyStopEngaged,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,
}

pub fn engage_emergency_stop(ctx: Context<EngageEmergencyStop>) -> Result<()> {
    ctx.accounts.vault.load_mut()?.engage_emergency_stop();

    events::emit_emergency_stop_engaged(
        ctx.accounts.vault.key(),
        ctx.accounts.authority.key(),
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}
