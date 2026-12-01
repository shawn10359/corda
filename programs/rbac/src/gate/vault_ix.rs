//! The [`VaultIx`] trait that lets a proxy dispatch into vault by
//! instruction type.

use anchor_lang::prelude::*;
use anchor_lang::Discriminator;

/// Binds a vault instruction type to its discriminator (via the supertrait
/// [`Discriminator`]) and to its CPI surface (the `Accounts`, `Args`, and
/// `cpi` method). One impl per gated vault instruction lives next to that
/// instruction's proxy handler. The single type parameter on
/// [`crate::gate::proxy_dispatch`] then drives both the permission check
/// and the dispatch, so they can't be mis-paired.
pub trait VaultIx<'info>: Discriminator {
    type Accounts: ToAccountMetas + ToAccountInfos<'info>;
    type Args;

    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()>;
}
