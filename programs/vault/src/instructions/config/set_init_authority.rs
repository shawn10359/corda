use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::state::ProtocolConfig;

#[derive(Accounts)]
pub struct SetInitAuthority<'info> {
    /// Existing singleton config PDA whose `init_authority` is being rotated.
    #[account(
        mut,
        seeds = [ProtocolConfig::SEED_PREFIX],
        bump = config.bump,
        constraint = config.init_authority == authority.key() @ VaultError::Unauthorized,
    )]
    pub config: Account<'info, ProtocolConfig>,

    /// The current `init_authority` — must sign the rotation.
    pub authority: Signer<'info>,

    /// The incoming `init_authority` — must sign so the key is proven
    /// reachable before authority is transferred over.
    pub new_authority: Signer<'info>,
}

pub fn set_init_authority(ctx: Context<SetInitAuthority>) -> Result<()> {
    ctx.accounts.config.init_authority = ctx.accounts.new_authority.key();

    Ok(())
}
