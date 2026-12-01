use anchor_lang::prelude::*;

use vault::cpi::accounts::EngageEmergencyStop as VaultEngageEmergencyStop;

use crate::gate::*;

#[derive(Accounts)]
pub struct EngageEmergencyStop<'info> {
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
}

impl<'info> VaultIx<'info> for vault::instruction::EngageEmergencyStop {
    type Accounts = VaultEngageEmergencyStop<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::engage_emergency_stop(ctx)
    }
}

impl<'info> VaultProxy<'info> for EngageEmergencyStop<'info> {
    type VaultIx = vault::instruction::EngageEmergencyStop;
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
    fn build_accounts(&self) -> VaultEngageEmergencyStop<'info> {
        VaultEngageEmergencyStop {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
        }
    }
}
