use anchor_lang::prelude::*;

use crate::errors::VaultError;
use crate::state::ProtocolConfig;

#[derive(Accounts)]
pub struct InitializeProtocolConfig<'info> {
    /// Singleton config PDA. Created once; pins who may call `initialize_vault`.
    #[account(
        init,
        payer = payer,
        space = ProtocolConfig::DISCRIMINATOR.len() + ProtocolConfig::INIT_SPACE,
        seeds = [ProtocolConfig::SEED_PREFIX],
        bump
    )]
    pub config: Account<'info, ProtocolConfig>,

    /// Funds creation of the protocol config. This is deliberately separate
    /// from the upgrade authority so the upgrade key does not need to hold SOL.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Must be the program's upgrade authority — proven via the `program_data`
    /// account below.
    pub upgrade_authority: Signer<'info>,

    /// This program's account, used to reach its `ProgramData`.
    #[account(
        constraint = program.programdata_address()? == Some(program_data.key())
            @ VaultError::Unauthorized
    )]
    pub program: Program<'info, crate::program::Vault>,

    /// The program's `ProgramData`; its `upgrade_authority_address` gates who
    /// may bootstrap the protocol config.
    #[account(
        constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key())
            @ VaultError::Unauthorized
    )]
    pub program_data: Account<'info, ProgramData>,

    pub system_program: Program<'info, System>,
}

pub fn initialize_protocol_config(
    ctx: Context<InitializeProtocolConfig>,
    init_authority: Pubkey,
) -> Result<()> {
    let config = &mut ctx.accounts.config;
    config.init_authority = init_authority;
    config.bump = ctx.bumps.config;

    Ok(())
}
