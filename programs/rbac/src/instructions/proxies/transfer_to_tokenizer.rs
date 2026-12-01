use anchor_lang::prelude::*;

use vault::cpi::accounts::TransferToTokenizer as VaultTransferToTokenizer;

use crate::gate::*;

#[derive(Accounts)]
pub struct TransferToTokenizer<'info> {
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

    /// CHECK: the `InvestmentProposal` whose stablecoin is being offramped.
    #[account(mut)]
    pub proposal: UncheckedAccount<'info>,

    /// CHECK: vault's stablecoin token account; the offramped stablecoin is drawn from
    /// here.
    #[account(mut)]
    pub stablecoin_vault: UncheckedAccount<'info>,

    /// CHECK: must equal `vault.offramp_destination` (the external
    /// tokenizer's stablecoin account); the destination is pinned by vault so a
    /// compromised curator cannot redirect.
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured stablecoin mint.
    pub stablecoin_mint: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `stablecoin_mint`.
    pub token_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::TransferToTokenizer {
    type Accounts = VaultTransferToTokenizer<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::transfer_to_tokenizer(ctx)
    }
}

impl<'info> VaultProxy<'info> for TransferToTokenizer<'info> {
    type VaultIx = vault::instruction::TransferToTokenizer;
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
    fn build_accounts(&self) -> VaultTransferToTokenizer<'info> {
        VaultTransferToTokenizer {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            proposal: self.proposal.to_account_info(),
            stablecoin_vault: self.stablecoin_vault.to_account_info(),
            destination: self.destination.to_account_info(),
            stablecoin_mint: self.stablecoin_mint.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }
}
