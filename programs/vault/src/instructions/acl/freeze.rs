use anchor_lang::prelude::*;
use anchor_spl::token::{
    freeze_account, thaw_account, FreezeAccount, Mint, ThawAccount, Token, TokenAccount,
};

use crate::errors::VaultError;
use crate::state::Vault;
use crate::token_ops;

/// Admin-only: freeze a specific vToken account via the legacy SPL Token
/// freeze authority. The vault PDA holds freeze authority on the mint, so
/// the CPI is signed with the vault's seeds. Whitelist status is not
/// checked — freezing is a compliance action that must be available
/// against any holder.
#[derive(Accounts)]
pub struct FreezeVtokenAccount<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Account<'info, Mint>,

    #[account(
        mut,
        token::mint = vtoken_mint,
        token::token_program = token_program,
    )]
    pub target_vtoken: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn freeze_vtoken_account(ctx: Context<FreezeVtokenAccount>) -> Result<()> {
    let (vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        (vault.vault_id, vault.bump)
    };
    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    freeze_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        FreezeAccount {
            account: ctx.accounts.target_vtoken.to_account_info(),
            mint: ctx.accounts.vtoken_mint.to_account_info(),
            authority: ctx.accounts.vault.to_account_info(),
        },
        signer_seeds,
    ))
}

/// Admin-only: thaw a specific vToken account. Counterpart to
/// `freeze_vtoken_account`.
#[derive(Accounts)]
pub struct ThawVtokenAccount<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Account<'info, Mint>,

    #[account(
        mut,
        token::mint = vtoken_mint,
        token::token_program = token_program,
    )]
    pub target_vtoken: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn thaw_vtoken_account(ctx: Context<ThawVtokenAccount>) -> Result<()> {
    let (vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        (vault.vault_id, vault.bump)
    };
    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    thaw_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        ThawAccount {
            account: ctx.accounts.target_vtoken.to_account_info(),
            mint: ctx.accounts.vtoken_mint.to_account_info(),
            authority: ctx.accounts.vault.to_account_info(),
        },
        signer_seeds,
    ))
}
