use anchor_lang::prelude::*;
use anchor_spl::token::Mint;

use crate::errors::VaultError;
use crate::events;
use crate::state::{Vault, VaultWhitelistEntry};

/// Admin instruction to whitelist an owner for this vault's vToken.
/// Creates an empty marker PDA at
/// `[VAULT_WHITELIST_ENTRY_SEED, vtoken_mint, owner]`. The PDA's existence
/// is the whitelist signal — it carries no data beyond Anchor's discriminator.
#[derive(Accounts)]
#[instruction(owner: Pubkey)]
pub struct AddToVtokenWhitelist<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    /// Rent payer for the whitelist entry. Distinct from `authority` because
    /// under RBAC the authority is a program-owned PDA and cannot be the
    /// source of `system_program::CreateAccount`.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = payer,
        space = VaultWhitelistEntry::DISCRIMINATOR.len() + VaultWhitelistEntry::INIT_SPACE,
        seeds = [
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.key().as_ref(),
            owner.as_ref()
        ],
        bump
    )]
    pub whitelist_entry: Box<Account<'info, VaultWhitelistEntry>>,

    pub system_program: Program<'info, System>,
}

pub fn add_to_vtoken_whitelist(ctx: Context<AddToVtokenWhitelist>, owner: Pubkey) -> Result<()> {
    ctx.accounts.whitelist_entry.bump = ctx.bumps.whitelist_entry;
    events::emit_vtoken_whitelist_added(
        ctx.accounts.vault.key(),
        owner,
        Clock::get()?.unix_timestamp,
    );
    Ok(())
}

/// Admin instruction to revoke whitelist for an owner. Closes the marker PDA;
/// the rent refund flows to `authority`.
#[derive(Accounts)]
#[instruction(owner: Pubkey)]
pub struct RemoveFromVtokenWhitelist<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.key().as_ref(),
            owner.as_ref()
        ],
        bump = whitelist_entry.bump,
        close = authority,
        owner = crate::ID @ VaultError::NotWhitelisted,
    )]
    pub whitelist_entry: Box<Account<'info, VaultWhitelistEntry>>,
}

pub fn remove_from_vtoken_whitelist(
    ctx: Context<RemoveFromVtokenWhitelist>,
    owner: Pubkey,
) -> Result<()> {
    events::emit_vtoken_whitelist_removed(
        ctx.accounts.vault.key(),
        owner,
        Clock::get()?.unix_timestamp,
    );
    Ok(())
}
