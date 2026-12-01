use anchor_lang::prelude::*;

use vault::cpi::accounts::SetDepositSnapshotTotals as VaultSetDepositSnapshotTotals;

use crate::gate::*;

#[derive(Accounts)]
pub struct SetDepositSnapshotTotals<'info> {
    /// RBAC config PDA for `vault` (at `[b"vault_authority", vault]`). Its
    /// `permissions[<vault_ix_discriminator>]` entry must equal `signer.key()`
    /// or the proxy fails.
    #[account(
        seeds = [VaultAuthority::SEED_PREFIX, vault.key().as_ref()],
        bump = vault_authority.load()?.bump,
        has_one = vault @ RbacError::WrongBinding,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    #[account(mut)]
    pub vault: AccountLoader<'info, Vault>,

    /// Must equal the authority granted for the underlying vault instruction
    /// via `set_vault_ix_permission`.
    pub signer: Signer<'info>,

    pub vault_program: Program<'info, VaultProgram>,

    /// CHECK: the sealed `DepositSnapshot` to price. Must already be sealed and
    /// not yet priced; the vault program enforces this.
    #[account(mut)]
    pub snapshot: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::SetDepositSnapshotTotals {
    type Accounts = VaultSetDepositSnapshotTotals<'info>;
    type Args = u64;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::set_deposit_snapshot_totals(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for SetDepositSnapshotTotals<'info> {
    type VaultIx = vault::instruction::SetDepositSnapshotTotals;
    fn vault_authority(&self) -> &AccountLoader<'info, VaultAuthority> {
        &self.vault_authority
    }
    fn vault_program(&self) -> &Program<'info, VaultProgram> {
        &self.vault_program
    }
    fn signer(&self) -> &Signer<'info> {
        &self.signer
    }
    fn vault_key(&self) -> Pubkey {
        self.vault.key()
    }
    fn build_accounts(&self) -> VaultSetDepositSnapshotTotals<'info> {
        VaultSetDepositSnapshotTotals {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            snapshot: self.snapshot.to_account_info(),
        }
    }
}
