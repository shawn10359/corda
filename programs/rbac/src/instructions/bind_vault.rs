use anchor_lang::prelude::*;

use vault::cpi::accounts::SetAuthority;
use vault::program::Vault as VaultProgram;
use vault_core::state::Vault;

use crate::error::RbacError;
use crate::state::VaultAuthority;

#[derive(Accounts)]
pub struct BindVault<'info> {
    /// PDA at `[b"vault_authority", vault]`. Initialised by this instruction
    /// and paid for by `payer`; must not already exist.
    #[account(
        init,
        payer = payer,
        space = VaultAuthority::DISCRIMINATOR.len() + std::mem::size_of::<VaultAuthority>(),
        seeds = [VaultAuthority::SEED_PREFIX, vault.key().as_ref()],
        bump,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    /// Funds creation of the RBAC authority PDA. This is separate from both
    /// the current vault authority and the future RBAC admin.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// The vault being bound. Its current `authority` must equal
    /// `bootstrap_authority`; the CPI to `vault::set_authority` then swaps it
    /// for `vault_authority`.
    #[account(
        mut,
        constraint = vault.load()?.authority == bootstrap_authority.key() @ RbacError::Unauthorized,
    )]
    pub vault: AccountLoader<'info, Vault>,

    /// Current vault authority. Authorises the `vault::set_authority` CPI.
    pub bootstrap_authority: Signer<'info>,

    /// Future RBAC admin. Signs to prove the key is reachable; written to
    /// `vault_authority.admin` and `vault_authority.rent_destination`.
    pub admin: Signer<'info>,

    pub vault_program: Program<'info, VaultProgram>,

    pub system_program: Program<'info, System>,
}

/// `expiry_window_seconds` bounds how far ahead a proxied transaction's
/// `expires_at` may be set; `0` means no bound. Required here rather than
/// defaulted so binding a vault states its window explicitly. Change it later
/// with `set_expiry_window`.
pub fn bind_vault(ctx: Context<BindVault>, expiry_window_seconds: u32) -> Result<()> {
    {
        let mut vault_authority = ctx.accounts.vault_authority.load_init()?;
        vault_authority.vault = ctx.accounts.vault.key();
        vault_authority.admin = ctx.accounts.admin.key();
        vault_authority.bump = ctx.bumps.vault_authority;
        vault_authority.rent_destination = ctx.accounts.admin.key();
        vault_authority.expiry_window_seconds = expiry_window_seconds;
    }

    let vault_key = ctx.accounts.vault.key();
    let bump = ctx.bumps.vault_authority;
    let signer_seeds: &[&[&[u8]]] = &[&[VaultAuthority::SEED_PREFIX, vault_key.as_ref(), &[bump]]];

    vault::cpi::set_authority(CpiContext::new_with_signer(
        ctx.accounts.vault_program.key(),
        SetAuthority {
            vault: ctx.accounts.vault.to_account_info(),
            authority: ctx.accounts.bootstrap_authority.to_account_info(),
            new_authority: ctx.accounts.vault_authority.to_account_info(),
        },
        signer_seeds,
    ))
}
