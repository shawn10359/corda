use anchor_lang::prelude::*;

use vault::cpi::accounts::AddToVtokenWhitelist as VaultAddToVtokenWhitelist;

use crate::gate::*;

#[derive(Accounts)]
#[instruction(owner: Pubkey)]
pub struct AddToVtokenWhitelist<'info> {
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

    /// Pays rent for the new whitelist entry PDA. Distinct from `signer`
    /// so the granted authority doesn't have to hold SOL.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: must be the vault's configured vToken mint.
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: whitelist entry PDA derived by vault from `[..., owner]`;
    /// initialised by this call and must not already exist.
    #[account(mut)]
    pub whitelist_entry: UncheckedAccount<'info>,

    /// CHECK: must be the System Program.
    pub system_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::AddToVtokenWhitelist {
    type Accounts = VaultAddToVtokenWhitelist<'info>;
    type Args = Pubkey;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::add_to_vtoken_whitelist(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for AddToVtokenWhitelist<'info> {
    type VaultIx = vault::instruction::AddToVtokenWhitelist;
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
    fn build_accounts(&self) -> VaultAddToVtokenWhitelist<'info> {
        VaultAddToVtokenWhitelist {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            payer: self.payer.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            whitelist_entry: self.whitelist_entry.to_account_info(),
            system_program: self.system_program.to_account_info(),
        }
    }
}
