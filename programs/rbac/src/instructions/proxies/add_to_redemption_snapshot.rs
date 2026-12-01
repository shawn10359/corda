use anchor_lang::prelude::*;

use vault::cpi::accounts::AddToRedemptionSnapshot as VaultAddToRedemptionSnapshot;

use crate::gate::*;

#[derive(Accounts)]
pub struct AddToRedemptionSnapshot<'info> {
    /// RBAC config PDA for `vault` (at `[b"vault_authority", vault]`). Its
    /// `permissions[<vault_ix_discriminator>]` entry must equal `signer.key()`
    /// or the proxy fails.
    #[account(
        seeds = [VaultAuthority::SEED_PREFIX, vault.key().as_ref()],
        bump = vault_authority.load()?.bump,
        has_one = vault @ RbacError::WrongBinding,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    pub vault: AccountLoader<'info, Vault>,

    /// Must equal the authority granted for the underlying vault instruction
    /// via `set_vault_ix_permission`.
    pub signer: Signer<'info>,

    pub vault_program: Program<'info, VaultProgram>,

    /// CHECK: the open `RedemptionSnapshot` to extend. Vault rejects sealed
    /// or finalized snapshots.
    #[account(mut)]
    pub snapshot: UncheckedAccount<'info>,
    // Remaining accounts: RedemptionProposal PDAs to add (forwarded to vault).
}

impl<'info> VaultIx<'info> for vault::instruction::AddToRedemptionSnapshot {
    type Accounts = VaultAddToRedemptionSnapshot<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::add_to_redemption_snapshot(ctx)
    }
}

impl<'info> VaultProxy<'info> for AddToRedemptionSnapshot<'info> {
    type VaultIx = vault::instruction::AddToRedemptionSnapshot;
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
    fn build_accounts(&self) -> VaultAddToRedemptionSnapshot<'info> {
        VaultAddToRedemptionSnapshot {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            snapshot: self.snapshot.to_account_info(),
        }
    }
}
