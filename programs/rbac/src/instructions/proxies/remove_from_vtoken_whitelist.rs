use anchor_lang::prelude::*;

use vault::cpi::accounts::RemoveFromVtokenWhitelist as VaultRemoveFromVtokenWhitelist;

use crate::gate::*;

#[derive(Accounts)]
#[instruction(owner: Pubkey)]
pub struct RemoveFromVtokenWhitelist<'info> {
    /// RBAC config PDA for `vault` (at `[b"vault_authority", vault]`). Its
    /// `permissions[<vault_ix_discriminator>]` entry must equal `signer.key()`
    /// or the proxy fails.
    #[account(
        mut,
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

    /// CHECK: whitelist entry PDA derived by vault from `[..., owner]`;
    /// closed by this call.
    #[account(mut)]
    pub whitelist_entry: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::RemoveFromVtokenWhitelist {
    type Accounts = VaultRemoveFromVtokenWhitelist<'info>;
    type Args = Pubkey;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::remove_from_vtoken_whitelist(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for RemoveFromVtokenWhitelist<'info> {
    type VaultIx = vault::instruction::RemoveFromVtokenWhitelist;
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
    fn build_accounts(&self) -> VaultRemoveFromVtokenWhitelist<'info> {
        VaultRemoveFromVtokenWhitelist {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            whitelist_entry: self.whitelist_entry.to_account_info(),
        }
    }
}
