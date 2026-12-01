use anchor_lang::prelude::*;
use anchor_spl::token::TokenAccount;

use oracle_wrapper::state::oracle_wrapper::OracleWrapperConfig;
use vault::cpi::accounts::UpdateVaultConfig as VaultUpdateVaultConfig;
use vault::UpdateVaultConfigParams;

use crate::gate::*;

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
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

    /// Forwarded to the vault CPI, which validates it against the vault's stablecoin
    /// mint before adopting it as the new fee recipient.
    pub fee_recipient: Option<Account<'info, TokenAccount>>,

    /// Forwarded to the vault CPI as the new offramp destination, validated
    /// like `fee_recipient`.
    pub offramp_destination: Option<Account<'info, TokenAccount>>,

    /// Forwarder to the vault CPI as the new oracle wrapper config
    pub oracle_wrapper_config: Option<Account<'info, OracleWrapperConfig>>,
}

impl<'info> VaultIx<'info> for vault::instruction::UpdateVaultConfig {
    type Accounts = VaultUpdateVaultConfig<'info>;
    type Args = UpdateVaultConfigParams;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::update_vault_config(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for UpdateConfig<'info> {
    type VaultIx = vault::instruction::UpdateVaultConfig;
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
    fn build_accounts(&self) -> VaultUpdateVaultConfig<'info> {
        VaultUpdateVaultConfig {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            fee_recipient: self.fee_recipient.as_ref().map(|a| a.to_account_info()),
            offramp_destination: self
                .offramp_destination
                .as_ref()
                .map(|a| a.to_account_info()),
            oracle_wrapper_config: self
                .oracle_wrapper_config
                .as_ref()
                .map(|a| a.to_account_info()),
        }
    }
}
