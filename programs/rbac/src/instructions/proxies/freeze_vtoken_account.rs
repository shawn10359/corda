use anchor_lang::prelude::*;

use vault::cpi::accounts::FreezeVtokenAccount as VaultFreezeVtokenAccount;

use crate::gate::*;

#[derive(Accounts)]
pub struct FreezeVtokenAccount<'info> {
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

    /// CHECK: must be the vault's configured vToken mint.
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: the vToken account to freeze. Must hold `vtoken_mint`.
    #[account(mut)]
    pub target_vtoken: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `vtoken_mint`.
    pub token_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::FreezeVtokenAccount {
    type Accounts = VaultFreezeVtokenAccount<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::freeze_vtoken_account(ctx)
    }
}

impl<'info> VaultProxy<'info> for FreezeVtokenAccount<'info> {
    type VaultIx = vault::instruction::FreezeVtokenAccount;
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
    fn build_accounts(&self) -> VaultFreezeVtokenAccount<'info> {
        VaultFreezeVtokenAccount {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            target_vtoken: self.target_vtoken.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }
}
