//! The [`VaultProxy`] trait and [`proxy_dispatch`] free fn.
//!
//! Each proxy's `Accounts` struct holds the four gate accounts
//! (`vault_authority`, `vault`, `signer`, `vault_program`) inline alongside
//! its instruction-specific accounts, and impls `VaultProxy` to expose them
//! plus the closure that maps the rbac accounts onto vault's CPI accounts.
//! [`proxy_dispatch`] then collapses every proxy handler in `lib.rs` to a
//! one-liner — the per-proxy logic lives entirely in the impl block
//! alongside the struct definition.

use anchor_lang::prelude::*;
use anchor_lang::Bumps;
use anchor_lang::Discriminator;

use vault::program::Vault as VaultProgram;

use crate::error::RbacError;
use crate::gate::vault_ix::VaultIx;
use crate::state::VaultAuthority;

/// Binds an rbac proxy's `Accounts` struct to the vault instruction it
/// dispatches to and exposes the four gate accounts the dispatch needs.
pub trait VaultProxy<'info>: Sized {
    /// The vault instruction this proxy gates.
    type VaultIx: VaultIx<'info>;

    fn vault_authority(&self) -> &AccountLoader<'info, VaultAuthority>;
    fn vault_program(&self) -> &Program<'info, VaultProgram>;
    fn signer(&self) -> &Signer<'info>;
    fn vault_key(&self) -> Pubkey;

    /// Build the vault CPI accounts struct from this proxy's accounts.
    fn build_accounts(&self) -> <Self::VaultIx as VaultIx<'info>>::Accounts;
}

/// One-line dispatch used by every proxy entry in `lib.rs`:
///
/// ```ignore
/// pub fn pause<'info>(ctx: Context<'info, Pause<'info>>, params: PauseParams, expires_at: i64) -> Result<()> {
///     proxy_dispatch::<Pause>(ctx, params, expires_at)
/// }
/// ```
///
/// Rejects expired transactions (`expires_at`), then runs the permission check
/// and PDA-signed CPI into vault, forwarding the handler's `remaining_accounts`
/// to vault unconditionally — vault decides whether to iterate them.
pub fn proxy_dispatch<'info, P>(
    ctx: Context<'info, P>,
    args: <P::VaultIx as VaultIx<'info>>::Args,
    expires_at: i64,
) -> Result<()>
where
    P: VaultProxy<'info> + Bumps,
{
    let accounts = ctx.accounts;

    let (granted, vault_authority_bump, expiry_window_seconds) = {
        let vault_authority = accounts.vault_authority().load()?;
        (
            vault_authority.permissions[<P::VaultIx>::DISCRIMINATOR[0] as usize],
            vault_authority.bump,
            vault_authority.expiry_window_seconds,
        )
    };

    crate::gate::require_valid_expiry(expires_at, expiry_window_seconds)?;
    require!(
        granted != Pubkey::default(),
        RbacError::VaultIxPermissionNotSet
    );
    require!(granted == accounts.signer().key(), RbacError::Unauthorized);

    let vault_key = accounts.vault_key();
    let signer_seeds: &[&[&[u8]]] = &[&[
        VaultAuthority::SEED_PREFIX,
        vault_key.as_ref(),
        &[vault_authority_bump],
    ]];
    let cpi_ctx = CpiContext::new_with_signer(
        accounts.vault_program().key(),
        accounts.build_accounts(),
        signer_seeds,
    )
    .with_remaining_accounts(ctx.remaining_accounts.to_vec());
    <P::VaultIx>::cpi(cpi_ctx, args)
}
