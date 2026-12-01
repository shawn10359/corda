use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::events;
use crate::state::Vault;

#[derive(Accounts)]
pub struct LiftEmergencyStop<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.is_emergency_stopped() @ VaultError::EmergencyStopNotEngaged,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,
}

pub fn lift_emergency_stop(ctx: Context<LiftEmergencyStop>) -> Result<()> {
    ctx.accounts.vault.load_mut()?.lift_emergency_stop();

    events::emit_emergency_stop_lifted(
        ctx.accounts.vault.key(),
        ctx.accounts.authority.key(),
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}
