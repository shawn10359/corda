use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::state::ProtocolConfig;

#[derive(Accounts)]
pub struct ResetInitAuthority<'info> {
    /// Existing singleton config PDA whose `init_authority` is being replaced.
    #[account(
        mut,
        seeds = [ProtocolConfig::SEED_PREFIX],
        bump = config.bump,
    )]
    pub config: Account<'info, ProtocolConfig>,

    /// Must be the program's upgrade authority — proven via the `program_data`
    /// account below. A program-derived address signing through CPI qualifies,
    /// which is how a multisig upgrade authority reaches this instruction.
    pub upgrade_authority: Signer<'info>,

    /// This program's account, used to reach its `ProgramData`.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ VaultError::Unauthorized
    )]
    pub program: Program<'info, crate::program::Vault>,

    /// The program's `ProgramData`; its `upgrade_authority_address` gates who
    /// may reset the init authority.
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key())
            @ VaultError::Unauthorized
    )]
    pub program_data: Account<'info, ProgramData>,
}

pub fn reset_init_authority(ctx: Context<ResetInitAuthority>, new_authority: Pubkey) -> Result<()> {
    ctx.accounts.config.init_authority = new_authority;

    Ok(())
}
