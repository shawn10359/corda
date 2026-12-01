use anchor_lang::prelude::*;

use vault::cpi::accounts::CreateRedemptionSnapshot as VaultCreateRedemptionSnapshot;

use crate::gate::*;

#[derive(Accounts)]
#[instruction(snapshot_id: u64)]
pub struct CreateRedemptionSnapshot<'info> {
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

    /// Pays rent for the snapshot PDA. Distinct from `signer` so the
    /// granted authority doesn't have to hold SOL.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: `RedemptionSnapshot` PDA derived by vault from `[..., vault,
    /// snapshot_id]`; initialised by this call and must not already exist.
    #[account(mut)]
    pub snapshot: UncheckedAccount<'info>,

    /// CHECK: must be the System Program.
    pub system_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::CreateRedemptionSnapshot {
    type Accounts = VaultCreateRedemptionSnapshot<'info>;
    type Args = u64;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::create_redemption_snapshot(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for CreateRedemptionSnapshot<'info> {
    type VaultIx = vault::instruction::CreateRedemptionSnapshot;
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
    fn build_accounts(&self) -> VaultCreateRedemptionSnapshot<'info> {
        VaultCreateRedemptionSnapshot {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            payer: self.payer.to_account_info(),
            snapshot: self.snapshot.to_account_info(),
            system_program: self.system_program.to_account_info(),
        }
    }
}
