use anchor_lang::prelude::*;

use crate::state::VaultAuthority;

#[derive(Accounts)]
pub struct ReclaimRent<'info> {
    /// PDA at `[b"vault_authority", vault_authority.vault]`. Seeds reference
    /// the account's own stored `vault` field, so the client SDK cannot
    /// auto-resolve this — pass the address explicitly.
    #[account(
        mut,
        seeds = [VaultAuthority::SEED_PREFIX, vault_authority.load()?.vault.as_ref()],
        bump = vault_authority.load()?.bump,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    /// CHECK: must equal `vault_authority.rent_destination`; receives the
    /// drained lamports.
    #[account(mut, address = vault_authority.load()?.rent_destination)]
    pub rent_destination: UncheckedAccount<'info>,
}

pub fn reclaim_rent(ctx: Context<ReclaimRent>) -> Result<()> {
    let vault_authority = &ctx.accounts.vault_authority.to_account_info();

    let rent_exempt_minimum = Rent::get()?.minimum_balance(vault_authority.data_len());
    let current = vault_authority.lamports();
    let excess = current.saturating_sub(rent_exempt_minimum);
    if excess == 0 {
        return Ok(());
    }

    let rent_destination = &ctx.accounts.rent_destination;
    **vault_authority.try_borrow_mut_lamports()? = current - excess;
    **rent_destination.try_borrow_mut_lamports()? = rent_destination.lamports() + excess;

    Ok(())
}
