use anchor_lang::prelude::*;

use vault::cpi::accounts::SealDepositSnapshot as VaultSealDepositSnapshot;

use crate::gate::*;

#[derive(Accounts)]
pub struct SealDepositSnapshot<'info> {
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

    /// CHECK: the open `DepositSnapshot` to seal. After sealing it accepts no
    /// further additions and becomes eligible for settlement.
    #[account(mut)]
    pub snapshot: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::SealDepositSnapshot {
    type Accounts = VaultSealDepositSnapshot<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::seal_deposit_snapshot(ctx)
    }
}

impl<'info> VaultProxy<'info> for SealDepositSnapshot<'info> {
    type VaultIx = vault::instruction::SealDepositSnapshot;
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
    fn build_accounts(&self) -> VaultSealDepositSnapshot<'info> {
        VaultSealDepositSnapshot {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            snapshot: self.snapshot.to_account_info(),
        }
    }
}
